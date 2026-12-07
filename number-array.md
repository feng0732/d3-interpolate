# number-array.md — 动画网格数值数组迁移定长类型数组评估

> 评估对象：本仓库 `d3-interpolate@3.0.2`（分支 `task/484`，基线提交 `2f4cba6`）的数值数组插值实现。
> 触发场景：动画网格把普通数值数组（`Array<number>`）替换为定长类型数组（`Float32Array` / `Float64Array` / 整型 `TypedArray`）；渲染器希望消除逐帧拷贝，时间轴则必须保留历史帧并支持拖回任意时刻。
> 结论均基于对 `src/` 的源码阅读和在 Node v24.14.1 下运行的实测探针；基线 `npx vitest run` 为 **21 个测试文件 / 149 个用例全部通过**，`npx eslint src` 无告警。

---

## 0. 结论摘要

1. **当前实现已经认识类型数组，但它的 API 契约是"返回一块内部复用缓冲、请立即消费"，不是"返回可留存的帧"。**
   `src/numberArray.js:12-14` 的 `isNumberArray` 用 `ArrayBuffer.isView(x) && !(x instanceof DataView)` 识别所有 TypedArray；当 `b` 是类型数组时，`interpolate`（`src/value.js:18`）和 `interpolateArray`（`src/array.js:5`）都会进入扁平的 `numberArray` 核，且输出缓冲 `c = b.slice()` 保持 `b` 的构造器类型（已有 `test/numberArray-test.js:23-28` 覆盖 Float64/Float32/Uint8/Uint16）。

2. **迁移本身在数值上分三档：**
   - 普通 `Array` → **`Float64Array`**：混合公式与运算精度完全相同（都是 IEEE-754 binary64），**动画逐位不变，可直接迁移**；唯一变化是结果的运行时类型从 `Array` 变成 `Float64Array`，影响 `Array.isArray`、`.push`、`JSON.stringify`（类型数组会序列化成 `{"0":…}` 而不是数组）和 `deepStrictEqual`。
   - → **`Float32Array`**：插值算术仍在 float64 中进行，但端点在写入帧缓冲时已被量化到 fp32、每帧结果写回输出时再量化一次；实测通道值量级 ±100 时最大漂移约 **7.4e-6**、均值约 **1.2e-6**。普通坐标/网格动画视觉无差异，但**不再位级一致**，依赖精确快照、断言或哈希的代码会看到变化。
   - → **`Uint8/Int8/…` 整型数组**：结果在写回类型数组时被**向零截断并按位宽取模（不是四舍五入）**，实测 `200.94 → 200`（四舍五入应为 201）、`127.9 → 127`、`-64.896 → -64`；`t` 超出 `[0,1]` 外推时还会发生回绕（`260 → 4`）。**这一档会明确改变可见动画**，必须把量化点显式收回到渲染边界（四舍五入 + 钳制），或接受原生整数管线的阶梯语义。`BigInt64Array/BigUint64Array` 当前实现**首次调用即抛 `TypeError`，不能迁移**。

3. **帧长度变化只按"位置前缀"配对，未配对通道的命运是不对称且静默的**（`src/numberArray.js:3-7`）：
   - 配对长度 `n = min(a.length, b.length)` 在构造插值器时一次性固化；
   - `a` 多出的尾部通道：**直接丢弃**（输出长度等于 `b.length`）；
   - `b` 多出的尾部通道：**永远保持 `b` 的原值**（输出缓冲由 `b.slice()` 初始化，循环从不写这些下标）——因此段首 `t=0` 时，新通道显示的已经是**目标帧的终值**，表现为"新通道在段首突然以终态出现"；
   - 输出的长度与构造器都由 `b`（目标帧）决定。时间轴用 `piecewise` 串联长度不同的帧时，跨段输出长度会切换（实测帧长序列 `2 → 3 → 1`，采样输出长度依次为 `3,3,1,1,1`），对假设固定步长的渲染器会造成越界/陈旧槽风险。

4. **"减少拷贝"与"保留历史"的矛盾是缓冲区归属问题，不是插值算法问题。**
   库存插值器每次调用都改写并返回同一块闭包内缓冲 `c`：实测连续调用 `i(0.5) === i(0.8)` 为 `true`；把 `i(0), i(.25), …, i(1)` 存入历史，5 个引用指向同一缓冲，最终内容全部是末帧 `t=1`。`quantize(interpolateNumberArray(a,b), n)` 因此产出 **n 个全等于末帧的别名样本**（普通数组走 `genericArray` 时同样如此）。此外，公式读取的是原始 `a`、`b` 引用（`src/numberArray.js:7`），**两个端点都不是值快照**——`b.slice()` 只复制了输出缓冲并顺带播种尾部；实测构造后修改端点 `a[0]=100, b[0]=999`，`t=0.5` 结果从 `[5,10]` 变成 `[549.5,10]`。若网格用环形缓冲复用帧槽，长寿命段插值器会读到被回收改写的端点，拖回历史时刻不再一致。

5. **推荐方案（第 7 节给出已验证参考实现）**：拆成三层——
   **(A) 历史帧层**：每帧提交时 `TypedArray.from(values)` 拷贝为不可变定长帧，历史只持有这些独立缓冲；
   **(B) 无状态采样核**：`interpolateNumberArrayInto(a, b, out, t, tailPolicy)` 把同一公式写入调用方缓冲，尾部策略显式化（`hold-b` 兼容旧行为 / `zero` 固定步长补零 / `drop` 只报前缀）；
   **(C) 渲染输出层**：渲染器持有唯一（或双）复用 `out`，每帧采样后立即上传/消费；需要留存或异步上传时才 `slice()` 克隆。
   参考实现已通过 **1400 组随机 `(a,b,t)` 在 Float64/Float32 下与库存核逐元素（同存储下位级）等价**的校验，以及变长帧、缓冲复用、拖回一致性、`quantize` 克隆修复、显式量化等全部检查。

6. **调用迁移清单见第 8 节**：哪些调用改参数类型即可、哪些必须改留存方式、哪些会改变画面，逐条列表。

---

## 1. 评估范围与验证方法

| 项 | 内容 |
|---|---|
| 关键源码 | `src/numberArray.js`（数值数组核 + `isNumberArray`）、`src/array.js`（`interpolateArray` / `genericArray`）、`src/value.js`（`interpolate` 类型路由）、`src/quantize.js`（均匀采样）、`src/piecewise.js`（分段时间轴）、`src/round.js`（标量显式取整） |
| 既有测试 | `test/numberArray-test.js`（7 例，含 TypedArray 类型保留、无符号数据、精确端点）、`test/array-test.js`、`test/quantize-test.js` |
| 基线验证 | `npx vitest run` → 21 files / 149 tests passed；`npx eslint src` → exit 0 |
| 行为实测 | 一次性 Node 探针（别名/长度矩阵/端点变异/六种存储量化/分派矩阵/piecewise/漂移统计/热路径计时）与独立适配层校验脚本；报告中的数值均来自这些运行 |

本报告只做评估与方案设计，**未修改 `src/` 与测试**；第 7 节的参考适配代码已在临时脚本中验证等价性后收录于此。

---

## 2. 当前插值实现的工作机制

### 2.1 数值数组核（`src/numberArray.js:1-10`）

```js
export default function(a, b) {
  if (!b) b = [];
  var n = a ? Math.min(b.length, a.length) : 0,
      c = b.slice(),          // 输出缓冲：类型/长度跟随 b，内容初始化为 b
      i;
  return function(t) {
    for (i = 0; i < n; ++i) c[i] = a[i] * (1 - t) + b[i] * t;
    return c;                 // 每次返回同一块 c
  };
}

export function isNumberArray(x) {
  return ArrayBuffer.isView(x) && !(x instanceof DataView);
}
```

四个必须看清的事实：

1. **公式本身与存储无关**：`a[i] * (1 - t) + b[i] * t` 在 JS 中一律以 Number（binary64）运算。类型数组只影响**读取端点时的拆箱**和**写入 `c[i]` 时的元素转换**。
2. **输出缓冲是闭包内唯一的可变状态**：`c` 只创建一次，每次调用就地覆写配对下标并返回同一引用。这是 d3 为 transition 逐帧应用设计的"零分配热路径"，但调用方若留存返回值就会发生别名。
3. **`c = b.slice()` 有两个职责**：提供复用输出槽；用 `b` 的值填满缓冲，使得 `b` 独有的尾部通道（下标 `≥ n`）在循环不覆盖的情况下自然保持目标帧值。注意公式行（第 7 行）读取的是**原始参数 `b[i]` 而不是 `c[i]`**，所以 `slice()` 并不是配对通道的端点快照。
4. **配对是位置前缀**：`n` 在构造时按当时的 `a.length/b.length` 计算；TypedArray 的 `length` 不可变，所以同一插值器生命周期内 `n` 稳定。

### 2.2 路由：哪些调用会进入这个核

`interpolate(a, b)`（`src/value.js:11-22`）与 `interpolateArray(a, b)`（`src/array.js:4-6`）的分派都**只看目标值 `b`**：

```js
// src/array.js:4-6
export default function(a, b) {
  return (isNumberArray(b) ? numberArray : genericArray)(a, b);
}
```

| `b` 的形态 | 路由 | 返回值类型 |
|---|---|---|
| `Float64Array/Float32Array/Int*Array/Uint*Array/Uint8ClampedArray/BigInt*Array`（非 DataView 的视图） | `numberArray` 扁平核 | 与 `b` 同构造器、同长度 |
| 普通 `Array`（元素为数值或嵌套结构） | `genericArray`（`src/array.js:8-22`） | 普通 `Array`（长度 `b.length`） |
| `DataView` | `isNumberArray` 为 false → `value.js` 最终落到 `object` 插值（实测 `interpolate([0], new DataView(buf))(0.5)` 返回普通对象） | object |
| `null/undefined/boolean` | `constant(b)` | 常量 |

`genericArray` 与扁平核语义同构：它为每个配对通道建一个 `value(a[i], b[i])` 插值器（纯数值通道即 `src/number.js` 的 `a*(1-t)+b*t`），同样只创建一次输出数组 `c` 并在每次调用时复用返回（`src/array.js:18-21`）。因此**别名/复用问题在普通数组路径上同样存在**，不是类型数组迁移引入的。

### 2.3 时间轴相关的两个组合器

- `piecewise(interpolate, values)`（`src/piecewise.js:3-11`）：为相邻帧对各建一个段插值器 `I[i]`；求值时把全局 `t∈[0,1]` 映射到段索引和段内 `local t`。每个段有自己的 `c`，所以**跨段返回的是不同缓冲**（实测 `pw(0.25) !== pw(0.75)`），但**同一段内多次调用仍别名**。边界约定：`t=0.5` 这类恰好落在帧时间点的值归入后一段的 `local=0`（实测见 4.2）。
- `quantize(interpolator, n)`（`src/quantize.js:1-5`）：`samples[i] = interpolator(i/(n-1))` 把 n 次返回值收进普通数组。对返回缓冲的数组插值器，这会把**同一引用放入 n 个槽位**——详见第 6 节，这正是"时间轴预生成历史帧"最容易踩的坑。

---

## 3. 迁移可行性：现状对类型数组的支持度

### 3.1 已经可用的部分（有测试背书）

`test/numberArray-test.js` 已覆盖：

- Float64 基本插值：`Float64Array.of(2,12) → Float64Array.of(4,24)`，`t=.5` 得 `Float64Array.of(3,18)`；
- `a` 多出元素被忽略、`b` 多出元素作为常量保留（第 9-15 行）；
- `undefined` 端点按空数组处理（第 17-21 行）；
- **输出类型跟随 `b`**：`b` 为 Float64/Float32/Uint8/Uint16 时结果 `instanceof` 对应构造器（第 23-28 行）；
- 无符号数据 `Uint8Array.of(1,12) → Uint8Array.of(255,0)`，`t=.5` 得 `[128,6]`（第 30-32 行）；
- 精确端点 `2e42 → 355` 在 `t=0/1` 不被破坏（第 34-38 行）。

也就是说，**"两端换成类型数组后调用 `interpolateNumberArray` / `interpolate` / `interpolateArray`"这条主路径在当前代码上就是受支持的**，不需要先改库。

### 3.2 拷贝与性能的实测数量级

热路径上每次 `i(t)` 只有定长循环写入，**不分配结果对象**（实测连续调用返回同一引用）。每段构造时仅有一次 `b.slice()`（O(`b.length`) 的一次性拷贝，同时充当输出缓冲）。在本机（Node 24，N=512 通道、50 万次求值、含预热）的代表性结果：

| 路径 | 耗时（首轮） | 吞吐（约） |
|---|---:|---:|
| `interpolateNumberArray` + `Float32Array` | 1096 ms | 234 M 通道/秒 |
| `interpolateNumberArray` + `Float64Array` | 1293 ms | 198 M 通道/秒 |
| `interpolateNumberArray` + 普通 `Array` | 1946 ms | 132 M 通道/秒 |
| `interpolateArray` + 普通数组（generic，逐通道闭包） | 1601 ms | 160 M 通道/秒 |
| `interpolateArray` + `Float32Array`（分派到扁平核） | 1409 ms | 182 M 通道/秒 |

（第二轮数值有 ±15% 波动，结论只取相对排序：扁平核 + 类型数组不劣于、通常快于普通数组 generic 路径；计时含 `t` 生成与一次 `r[0]` 读取，仅作数量级参考。）

对"渲染器减少拷贝"的含义：

- 若动画网格**端到端使用类型数组**，库存核返回的 `c` 本身就是连续的 `ArrayBuffer` 支撑视图，渲染器可直接 `gl.bufferSubData` / `bufferData` 上传，**逐帧无需 JS 侧拷贝**；迁移前若每帧把普通数组 `new Float32Array(plain)` 再上传，反而会多出一次 O(n) 转换拷贝——端到端迁移正好消掉它。
- 历史存储体积（C 通道、F 帧，每帧定长）：`Float64` ≈ `8CF` 字节、`Float32` ≈ `4CF`、`Uint8` ≈ `CF`。同构 double 普通数组在 V8 中通常也是 unboxed double 后备存储（约 8 B/通道，与 Float64 相当），但类型数组的宽度保证、跨引擎/跨 Worker/WASM 一致性和可直接传输是普通数组给不了的；选 Float32/Uint8 可把历史内存相对 double 降到 1/2、1/8。
- **为回放一致性而新增的拷贝只有一类：把采样结果/提交帧克隆进历史**（第 6、7 节）。这笔拷贝不可避免，且应显式发生在"提交/留存"边界，而不是每帧渲染热路径上。

### 3.3 消费侧兼容性事实（实测）

把结果从 `Array` 换成 TypedArray 后，以下旧习惯会出问题：

- `Array.isArray(result) === false`；`result.push/pop/splice` 不存在（`typeof result.push === "undefined"`），但 `map/filter/slice/fill/subarray` 可用，且 `map/slice` 返回同构造器类型；
- `JSON.stringify(Float64Array.of(3,18))` 得到 `"{"0":3,"1":18}` 而**不是** `"[3,18]"`（TypedArray 不是 Array 异域对象，JSON 按带数字键的普通对象序列化）；走 JSON 存档/日志的旧代码需要先 `Array.from`；
- `assert.deepStrictEqual(typed, [3,18])` 两个方向都失败（原型/构造器不同）；现有测试之所以通过，是因为断言两侧都是同类型数组；
- 展开 `[...result]`、`Array.from(result)`、`for...of`、按索引读写均正常；结构化克隆（IndexedDB/PostMessage）原生支持 TypedArray。

---

## 4. 帧长度变化如何影响未配对通道

### 4.1 规则形式化与实测矩阵

设段两端为 `a`（前一帧）、`b`（后一帧），长度 `la = a.length`、`lb = b.length`。库存行为：

```
n = min(la, lb)                 // 配对前缀长度，构造时固化
c = new 与 b 同构造器、长度 lb 的缓冲，内容 = b
对 t: 对 i ∈ [0, n):  c[i] = a[i]*(1-t) + b[i]*t
      c 的下标 [n, lb) 从不被写 → 恒等于 b[i]   （b 独有通道）
a 的下标 [lb, la)：从不被读取 → 不存在于输出     （a 独有通道被丢弃）
```

实测（`interpolateNumberArray`，逐 `t` 调用）：

| 帧对 | `t=0` | `t=0.5` | `t=1` |
|---|---|---|---|
| `a=Float64[2,12,999]`（长 3）→ `b=Float64[4,24]`（长 2） | `[2,12]` | `[3,18]` | `[4,24]` |
| `a=Float64[2,12]`（长 2）→ `b=Float64[4,24,12]`（长 3） | `[2,12,12]` | `[3,18,12]` | `[4,24,12]` |
| `a=Float64[1,2]` → `b=Float64[]`（长 0） | `[]` | `[]` | `[]` |
| `a=undefined` → `b=Float64[7,8]` | `[7,8]`（任意 t） | — | — |

由此得到帧长变化的四个具体效应：

1. **缩短（`la > lb`）**：输出长度在该段内恒为 `lb`，`a` 的尾部通道从第一帧求值起就消失。若渲染器按"上一帧通道数"或固定 stride 索引，会读到长度变化；若它持有一块更大的复用缓冲并按旧长度读取，尾部是**陈旧数据**（库存核每次返回的 `c` 本身长度就是 `lb`，所以直接用返回值不会有陈旧槽，但调用方自己的池化 `out` 会——见第 7 节策略）。
2. **增长（`la < lb`）**：`b` 独有通道在整段 `t∈[0,1]` 上恒定为 `b` 的值。注意在段起点 `t=0`，配对前缀显示 `a` 的值，而新通道显示的却是**目标帧终值**（上表 `t=0 → [2,12,12]` 的第三个通道）。拖入该段开头时，新增通道是"以终态凭空出现"，没有从任何默认值/前帧值过渡。
3. **输出契约随目标帧走**：同一时间轴上不同段的返回长度/构造器可以不同（构造器由各段 `b` 决定；若所有帧同一类型则构造器一致）。
4. **配对只有位置语义，没有通道身份**：实现不做通道名/ID 匹配。若网格在帧间重排通道顺序（同一索引语义改变），会把不相干通道线性混合；帧长变化只是这个问题在数量上的表现。通道布局发生版本变化时，需要显式通道映射，不能依赖下标。

### 4.2 在 `piecewise` 时间轴上的实测

用帧序列 `F0=Float64[0,0]`（len 2）、`F1=Float64[10,10,100]`（len 3，增长）、`F2=Float64[20]`（len 1，缩短）构造 `piecewise(interpolateNumberArray, frames)`：

| 全局 `t` | 落入段/局部 t | 返回长度 | 内容 |
|---|---|---:|---|
| 0.00 | 段 0，local 0 | 3 | `[0, 0, 100]` |
| 0.25 | 段 0，local 0.5 | 3 | `[5, 5, 100]` |
| 0.50 | 段 1，local 0（边界归后段） | 1 | `[10]` |
| 0.75 | 段 1，local 0.5 | 1 | `[15]` |
| 1.00 | 段 1，local 1 | 1 | `[20]` |

可以清楚看到 `t≈0.5` 的边界处输出从长度 3 的 `[≈10,≈10,100]` 切到长度 1 的 `[10]`：通道数突变 + 第三个通道（值 100）瞬间消失。这正是"时间轴允许拖回任意时刻"时必须由适配层统一处理的部分——库存组合器只保证段内数学正确，不保证跨段布局连续。

### 4.3 端点不是快照：缓冲池化的直接风险

如 2.1 所述，核在每次调用时实时索引原始 `a`、`b`。实测：

```js
const a = Float64Array.of(0, 0), b = Float64Array.of(10, 20);
const i = interpolateNumberArray(a, b);
i(0.5)            // [5, 10]
a[0] = 100;       // 帧槽被池化复用 / 被采集线程改写
b[0] = 999;       // 目标帧同样被改
i(0.5)            // [549.5, 10]  ← 公式读取到了新端点
```

唯一被"快照"的是输出缓冲里的 `b` 尾部下标（循环不覆盖处）。因此迁移到定长数组并引入缓冲池后，**如果把会被复用的帧缓冲直接传给长寿命插值器，历史回放就会随缓冲复用而漂移**。这是本次迁移在一致性上最需要堵的洞：历史帧必须是提交后不可变的独立缓冲（第 7 节 A 层），或者采样核每次只接收当前不可变帧。

---

## 5. 不同数值存储下，量化在什么时机进入计算

### 5.1 先分清四个阶段

```
[帧采集/加载]            [插值求值]                 [结果落槽]              [下游边界]
  写入帧 TypedArray  →   a*(1-t)+b*t  (binary64) →  c[i] = 结果 类型转换 →  GPU 上传 / 序列化 /
  量化点 ①               无量化（仅 f64 算术舍入）   量化点 ②（每帧每通道）   interpolateRound / 显式 round 量化点 ③
```

关键性质：

- **插值循环内部没有任何量化算子**；`*`、`+` 的舍入是 binary64 固有舍入，普通数组旧路径也一样。
- 量化只发生在**跨越存储元素类型的写入转换**上（TypedArray 的 `SetValueInBuffer`）。
- 每次求值都从端点 `a/b` 重新计算、只覆写输出槽 `c`，**量化后的 `c` 不会回灌为下次计算的端点**，所以不存在"逐帧量化误差累积"；同一 `(a,b,t)` 重复/乱序调用得到字节一致的结果（实测扫过 `t=0…1` 后再回 `t=0.5` 仍为 `[5,10]`）。回放不一致只可能来自第 4.3、6 节的别名/可变端点，而非数值累积。

### 5.2 各存储类型的量化时机与规则（实测对照）

| 存储 | 元素表示 | 量化进入时机 | 写入转换规则 | 实测例证 | 对动画的影响 |
|---|---|---|---|---|---|
| 普通 `Array<number>` | JS Number = binary64（同构 double 数组在 V8 后备存储亦为 unboxed double） | **无存储量化**；只有算术本身的 f64 舍入 | 直接存 Number | `[0.1,0.2]` 混合 `t=.5` → `0.15000000000000002`，与裸表达式严格相等 | 迁移到 Float64 数值等价 |
| `Float64Array` | binary64 | 写入时按 binary64 存储；与 Number 同精度，**等效无额外量化** | 原样（f64→f64） | `Float64[0.1],Float64[0.2] @.5` 与 `0.1*.5+0.2*.5` 严格相等 | 与旧普通数组路径逐位一致 |
| `Float32Array` | binary32（约 7 位十进制有效数字） | **两个量化点**：① 端点帧写入（`new Float32Array`/`from`/下标赋值）时；② 每帧结果写回 `c/out` 时 | round-to-nearest-even（`Math.fround` 同规则） | 端点读回 `0.1→0.10000000149011612`、`0.2→0.20000000298023224`；混合输出 `0.15000000596046448 === Math.fround(读回值的 f64 混合)`；`0→1 @0.1` 输出 `0.10000000149011612 === Math.fround(0.1)` | 微差（见 5.3），通常不可见；非位级一致 |
| `Int8/Uint8/Int16/Uint16/Int32/Uint32Array` | 定宽整数 | ① 端点写入；② **每帧结果写回（决定画面的量化点）** | **向零截断**（`ToInt/ToUint`：`trunc` 后按 `2^bits` 取模）；NaN/±Inf → 0 | `Uint8[0]→Uint8[255] @0.788` 裸混合 `200.94` → 存 **200**；`Uint8[127]→[128] @0.9` 裸值 `127.9` → **127**；`Int8[-128]→[0] @0.493` 裸值 `-64.896` → **-64**；`Int32[1]→[2] @.5` 裸值 `1.5` → **1**；外推 `Uint8[250]→[255] @t=2` 裸值 `260` → 模 256 = **4**（回绕） | **明显阶梯化 + 系统性截断偏差 + 越界回绕**，画面改变 |
| `Uint8ClampedArray` | 0–255 整数 | 同上两个写入点 | 最近舍入（半数 tie-to-even）**并钳制到 [0,255]** | 同例 `200.94` → **201**；外推 `260` → **255** | 适合字节颜色/网格；仍是 8-bit 阶梯，但无截断偏置与回绕 |
| `BigInt64Array/BigUint64Array` | BigInt | 不存在浮点量化；类型体系不兼容 | 赋 Number 直接 `TypeError`；BigInt 与 Number 做 `*` 也抛错 | `interpolateNumberArray(BigInt64[1,2], BigInt64[3,4])` 构造成功（`slice` 可行），首次 `i(.5)` 抛 `TypeError: Cannot mix BigInt and other types` | **当前核完全不支持**，不能作为迁移目标 |
| `DataView` | 按显式端序/宽度读写 | 不经过 `isNumberArray` 核 | — | 路由到 `object` 插值 | 不在本次数值数组迁移范围 |

补充：库内已有的 `src/round.js:1-5`（`interpolateRound`）是**标量**通道在计算返回时 `Math.round` 的显式量化（量化点 ③ 的标量版）；数组版没有对应物，第 7 节的 `quantizeClampedInto` 填补这个位置。

### 5.3 漂移量级实测

- **Float32 迁移**（20000 个随机通道，端点与输出均按 fp32 转换，对照原始 double 连续值）：最大绝对误差 **7.39e-6**，平均 **1.24e-6**（通道值均匀分布在 ±100 量级；误差随数值尺度线性放大，坐标若到 1e4 量级则绝对误差约 1e-2 量级，需按网格实际量程评估）。
- **Uint8 隐式截断**（5040 个端点落在 [0,255] 的随机通道）：相对连续真值最大偏差 **≈1.95**、平均 **≈0.99**——误差来自端点写入截断（≤1）与输出截断（≤1）叠加，且偏差方向固定（向下）。
- **同场景改用显式 `Math.round`（端点仍截断）**：最大 ≈1.46、平均 ≈0.53；若端点本身就是原生整数帧（字节网格的常态），则只剩输出一次舍入，单通道误差 ≤0.5 且无系统性方向偏置。

**选型含义**：历史主存与混合工作缓冲优先 `Float64Array`（零数值语义变化、回放可严格复现）；带宽/内存敏感且值域普通时用 `Float32Array`（接受 ~1e-6 相对误差并更新精确断言）；整型存储只用于本就按整数量化的通道（如 RGBA 字节、量化顶点），并且**量化应在渲染边界用"舍入+钳制"显式完成一次**，不要依赖 TypedArray 写入的截断/回绕语义——尤其时间轴允许拖到段外或使用外推型插值时。

---

## 6. 缓冲区复用与回放一致性的矛盾

### 6.1 别名事实（实测）

```js
const i = interpolateNumberArray(Float64Array.of(0, 0), Float64Array.of(10, 20));
i(0.5) === i(0.8)                 // true：同一块 c
const history = [i(0), i(.25), i(.5), i(.75), i(1)];
history.every(h => h === history[0])   // true
history.map(h => Array.from(h))
// 全部为 [10, 20]（最后一次调用 t=1 的内容）
i(0.5)                            // 扫完后再拖回 → [5, 10]，计算本身确定性正确
```

`quantize` 放大了这个问题：

```js
quantize(interpolateNumberArray(Float64[0,0], Float64[10,20]), 5)
// => [c, c, c, c, c]，每个 c 此刻都是 [10,20]
quantize(interpolateArray([0,0], [10,20]), 5)   // 普通数组 generic 路径同样 5 个别名、全为末帧
```

根因：`quantize` 只收集返回值引用，而数组插值器的返回值是可变复用缓冲；标量 `interpolateNumber` 返回原始 Number（不可变），所以 `test/quantize-test.js` 里的标量/颜色用例没有暴露此问题。

### 6.2 需求拆解

- **渲染器要的复用**：每帧写同一块输出缓冲、零分配、可直接上传——库存核的 `c` 已经满足（单段场景）。
- **时间轴要的一致性**：历史帧不可变、任意 `t` 可重复求值、拖回看到当时画面；预生成的帧序列必须互不别名。
- 两者并不冲突，前提是区分**两块缓冲**：
  - **工作/输出缓冲**：可复用、可被下一帧覆盖，归渲染热路径所有；
  - **历史帧缓冲**：提交即冻结、每帧独立，归时间轴所有，只被读取。
- 库存 API 把这两者压成了同一块闭包 `c`（且端点也不快照，见 4.3），所以**直接把 `i(t)` 的返回值塞进历史或交给异步渲染，必然坏**。这不是迁移到 TypedArray 引起的，但迁移正好是重建这条边界的时机。

### 6.3 三种可行策略的权衡

| 策略 | 做法 | 拷贝量 | 回放一致性 | 适用 |
|---|---|---|---|---|
| 即时消费（库存模式） | 每帧 `const buf = i(t);` 立刻写 DOM / `gl.bufferSubData` | 热路径 0 拷贝；每段一次 `slice` | 同段内重复 `t` 确定；但不能留存 | d3-transition 式逐帧动画、单段实时渲染 |
| 采样即克隆 | 留存/预生成时 `i(t).slice()`（TypedArray/Array 都有 `slice`） | 每个历史样本一次 O(n) 拷贝 | 好；克隆体独立 | 改动最小的时间轴补丁、`quantize` 修复 |
| 分层适配（推荐） | 不可变历史帧 + 无状态 `into` 核 + 渲染侧固定 `out` + `snapshot()` 显式克隆 | 提交每帧一次拷贝；渲染热路径 0 拷贝；导出/存档时再拷贝 | 最好：端点冻结、核纯函数、尾部策略显式、量化边界明确 | 动画网格、变长帧、拖拽时间轴、GPU 渲染 |

---

## 7. 适配方案：缓冲复用 + 回放一致的三层结构

下面给出推荐适配层的参考实现。代码已在本仓库环境用临时校验脚本验证：`interpolateNumberArrayInto(..., HOLD_B)` 与库存 `interpolateNumberArray` 在 **200 组随机帧对 × 7 个 t × Float64/Float32 = 1400 次**求值上结果完全一致（同存储下逐元素 `===`）；`ZERO/DROP` 策略、显式量化、`NumberFrameTimeline` 的复用/拖回/快照、`quantize + snapshotOf` 历史修复全部断言通过。

### 7.1 无状态采样核 + 显式通道策略

```js
// numberFrameAdapter.js（参考实现）
export const Tail = {
  HOLD_B: "hold-b", // 与现行 interpolateNumberArray 完全一致：b 独有通道保持 b 值
  ZERO:   "zero",   // 配对前缀混合，其余输出槽清零（固定 stride 的 GPU 布局）
  DROP:   "drop"    // 只输出配对前缀，调用方按返回 valid 截取
};

// 与 src/numberArray.js:7 同一公式；算术始终在 Number(binary64) 中进行。
// out 由调用方拥有并跨帧复用；函数无闭包状态、不分配结果。
export function interpolateNumberArrayInto(a, b, out, t, tail = Tail.HOLD_B) {
  const na = a ? a.length : 0;
  const nb = b ? b.length : 0;
  const pair = Math.min(na, nb, out.length);

  for (let i = 0; i < pair; ++i) {
    out[i] = a[i] * (1 - t) + b[i] * t;
  }

  let valid;
  if (tail === Tail.DROP) {
    valid = pair;                                  // 只有位置配对前缀
  } else if (tail === Tail.HOLD_B) {
    for (let i = pair; i < nb && i < out.length; ++i) out[i] = b[i]; // b 独有尾部保持目标值
    for (let i = Math.max(pair, nb); i < out.length; ++i) out[i] = 0; // out 比 b 长的容量槽清零
    valid = Math.min(nb, out.length);              // 有效长度沿用库存契约：跟随 b
  } else { // ZERO：为固定步长渲染缓冲把所有非配对槽显式清零，杜绝陈旧数据
    for (let i = pair; i < out.length; ++i) out[i] = 0;
    valid = Math.min(nb, out.length);
  }
  return {valid, pair}; // 渲染器可上传整个 out（固定 stride）或 out.subarray(0, valid)
}

// 渲染/上传边界的显式量化：最近舍入 + 钳制（字节通道用，替代 TypedArray 写入的截断/回绕）
export function quantizeClampedInto(src, dst, lo = 0, hi = 255) {
  const n = Math.min(src.length, dst.length);
  for (let i = 0; i < n; ++i) {
    let v = Math.round(src[i]);
    if (v < lo) v = lo;
    else if (v > hi) v = hi;
    dst[i] = v;
  }
  return dst;
}
```

与库存核的差别只有三点，且都面向本次迁移的问题：

1. **输出缓冲由调用方提供**（`out`），渲染器可以持有固定容量缓冲并跨段/跨帧复用，也可以为不同段传精确长度缓冲；
2. **尾部策略显式化**，不再依赖 `b.slice()` 的隐式播种，变长帧时不会把上一段的陈旧值留在池化缓冲里；
3. 返回 `valid`，让"有效通道数"成为显式契约，配合帧元数据（长度/布局版本）驱动渲染步长。

`HOLD_B` 策略在 `out.length === b.length` 时与库存实现数学与存储结果完全相同（包括 Float32 下 `b[i]` 读出再写回的幂等性，已随机验证）。

### 7.2 时间轴：不可变历史帧 + 复用渲染缓冲

```js
export class NumberFrameTimeline {
  // Frame：历史帧构造器（Float64Array / Float32Array / Uint8ClampedArray …）
  // capacity：渲染 out 的固定容量（网格最大通道数）；0 表示快照时按最大帧长分配
  constructor({Frame = Float64Array, capacity = 0, tail = Tail.HOLD_B} = {}) {
    this.Frame = Frame;
    this.capacity = capacity;
    this.tail = tail;
    this.times = [];   // 帧时间戳（单调）
    this.frames = [];  // 提交后不可变的定长帧
  }

  // 采集/加载入口：拷贝成独立定长帧。此后任何池化源缓冲都可以被回收复用，
  // 历史帧不受影响——这是回放一致性的关键一笔拷贝。
  commit(time, values) {
    const frame = this.Frame.from(values);
    this.times.push(time);
    this.frames.push(frame);
    return frame;
  }

  // 把任意时间映射到相邻帧段与段内 local t（越界钳到首/末帧）
  segmentAt(time) {
    const ts = this.times, n = ts.length;
    if (n === 0) throw new Error("empty timeline");
    if (time <= ts[0]) return {a: this.frames[0], b: this.frames[0], local: 0};
    const last = n - 1;
    if (time >= ts[last]) return {a: this.frames[last], b: this.frames[last], local: 1};
    let seg = 0;
    while (seg < last - 1 && time > ts[seg + 1]) ++seg;
    const span = ts[seg + 1] - ts[seg];
    return {
      a: this.frames[seg],
      b: this.frames[seg + 1],
      local: span === 0 ? 0 : (time - ts[seg]) / span
    };
  }

  // 渲染热路径：写入调用方复用的 out，零分配
  sample(time, out) {
    const {a, b, local} = this.segmentAt(time);
    return interpolateNumberArrayInto(a, b, out, local, this.tail);
  }

  // 历史/导出/异步用：返回一块全新的紧凑独立帧，绝不是内部复用缓冲
  snapshot(time) {
    const cap = this.capacity || Math.max(...this.frames.map(f => f.length));
    const out = new this.Frame(cap);
    const {valid} = this.sample(time, out);
    return out.subarray(0, valid).slice();
  }
}

// 继续直接使用库存 interpolateNumberArray 时的留存助手：
// 永远不要把 interp(t) 本身放进历史，存它的克隆。
export function snapshotOf(interp, t) {
  return interp(t).slice();
}
```

### 7.3 渲染循环与历史预生成的接法

```js
// —— 初始化 ——
const timeline = new NumberFrameTimeline({
  Frame: Float32Array,          // 历史主存：要严格复现选 Float64Array
  capacity: MAX_CHANNELS,       // 网格通道上限，定长 GPU 布局按此 stride
  tail: Tail.ZERO               // 变长帧时非有效槽补零，避免陈旧数据
});
gridFrames.forEach((f, i) => timeline.commit(f.time, f.channels)); // f.channels 可为普通数组/类型数组

const renderOut = new Float32Array(MAX_CHANNELS); // 渲染器唯一复用缓冲
const byteOut = new Uint8ClampedArray(MAX_CHANNELS); // 若上传字节纹理/顶点

// —— 每帧渲染 / 拖拽 scrub ——
function draw(time) {
  const {valid} = timeline.sample(time, renderOut);

  // 路线 A：浮点 GPU 属性，直接上传整块（固定 stride，尾部已补零）
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, renderOut);

  // 路线 B：字节通道，量化收敛在上传边界、只做一次（替代整型 TypedArray 写入的截断）
  // quantizeClampedInto(renderOut, byteOut);
  // gl.bufferSubData(gl.ARRAY_BUFFER, 0, byteOut);

  // 若只需有效前缀而非固定 stride：renderOut.subarray(0, valid)
}

// —— 时间轴预生成历史帧（修复 quantize 别名）——
const seg = interpolateNumberArray(frameA, frameB);
const historyFrames = quantize((t) => snapshotOf(seg, t), FRAME_COUNT);
// 每个 historyFrames[i] 都是独立 TypedArray；可安全长期持有、序列化（先 Array.from）、拖回
```

实测验证过的行为链（校验脚本输出）：

- `t=0.5` 采样进共享 `renderBuf` 得 `[5,10,50]`；`snapshot(0.5)` 得到独立 `Float32Array[5,10,50]`；
- 再采样 `t=1.5`（帧长 2→1 的缩短段）缓冲变为 `[15,0,0]`（有效通道 1 个 + 补零）；
- 拖回 `t=0.5` 缓冲恢复 `[5,10,50]`，而早先快照内容不受缓冲复用影响；
- `snapshot(0/1/2)` 分别得到紧凑帧 `[0,0,0]`、`[10,20,100]`、`[20]`；
- `quantize((t) => snapshotOf(interp,t), 5)` 得到 `[[0,0],[2.5,5],[5,10],[7.5,15],[10,20]]` 五个独立缓冲；改写其中一帧不影响其他帧与插值器。

### 7.4 关键设计决策与理由

1. **历史用什么存储？** 追求回放位级一致与数值安全选 `Float64Array`（与旧 `Array` 路径同精度，第 5.2 节）；追求内存/带宽选 `Float32Array`，并把 ~1e-6 量级漂移写入验收容差；原生整数通道可用 `Uint8ClampedArray` 存历史，但更稳妥的是历史保持浮点、在 `quantizeClampedInto` 边界一次性量化。**不要用普通整型 `Uint8Array` 的隐式截断作为动画量化语义**，也不要迁入 BigInt 数组。
2. **拷贝发生在哪？** 仅两个边界：`commit`（源采集缓冲 → 不可变历史帧，一次）和 `snapshot`/异步提交（工作缓冲 → 留存帧，一次）。渲染热路径零分配、零拷贝。若上传使用 Transferable/Worker 转移或异步 GPU 拷贝，不能转移复用中的 `renderOut`，需双缓冲或在提交点克隆。
3. **环形历史的注意事项**：若历史深度有上限并用环形 `TypedArray` 槽，槽位在被淘汰前可以复用，但 `commit` 时必须把数据**拷贝进**环形槽（`set(values)`/`from`），且时间轴对外只暴露这些槽的只读视图；绝不能把采集侧池化缓冲直接作为历史帧引用（4.3 的变异实验就是反例）。
4. **长度策略随帧元数据走**：每帧记录 `{time, length, layoutVersion, storage}`；渲染端按 `valid` 或固定 stride 组织属性；通道重排/语义变更用显式映射表，不用位置配对硬混。
5. **与库共存**：本方案不要求改 `d3-interpolate`。若希望上游原生支持，可向后兼容地给 `interpolateNumberArray(a,b)` 增加可选 `out`/`options`（不传时维持返回内部 `c` 的旧契约），或新增 `interpolateNumberArrayInto` 导出；现有 149 个测试与全部旧调用不受影响。

### 7.5 建议落地步骤

1. 选定历史存储与通道策略（建议默认 `Float64Array` + `HOLD_B` 先求等价，渲染端再按 GPU 需求转 Float32/字节）。
2. 在网格适配层引入第 7.1/7.2 节代码，先用 `HOLD_B` + 精确长度 `out` 与库存核做双跑等价校验（可直接复用第 9 节的随机对比思路）。
3. 把帧提交全部收口到 `commit()`（拷贝 + 冻结约定），排查所有把帧缓冲放回对象池/被采集循环改写的路径。
4. 时间轴历史/预生成改用 `snapshot()` 或 `quantize + snapshotOf`；拖拽渲染改走 `timeline.sample(time, renderOut)`。
5. 按第 8 节清单修消费侧类型兼容（`Array.isArray`、JSON、断言、`.push` 等）。
6. 补回归测试：变长帧对（2→3、3→1）的尾部值与 `valid`；历史帧独立性（改一个快照不影响其他）；扫掠后拖回的字节一致性；Float32 容差；整数边界 `quantizeClampedInto` 的舍入/钳制。
7. 灰度双跑：新旧路径对同一时间轴采样 diff，Float64 应零差异；Float32/整数按第 5.3 节量级设阈值。

---

## 8. 旧调用迁移分类：哪些可直接迁移，哪些会改变可见动画

图例：✅ 直接迁移（画面不变，仅可能有消费侧类型适配）；🟡 可迁移但有可观测数值/类型差异；🔁 必须改用法否则历史/回放出错；🔴 不建议按该方式迁移（改变画面或直接报错）。

| # | 旧调用 / 场景 | 当前路由与行为 | 迁移做法 | 结论 | 可见动画影响与注意 |
|---|---|---|---|---|---|
| 1 | `interpolateNumberArray(plainA, plainB)(t)` 直接调用扁平核 | 公式 f64，`c = plainB.slice()` 为普通数组，返回可复用 `Array` | 两端参数改为 `Float64Array`（或至少 `b` 为 Float64） | ✅ | **数值逐位不变**；返回变为 `Float64Array`。消费端若需要数组语义用 `Array.from(r)`；`deepStrictEqual` 断言要换成同类型 |
| 2 | `interpolate(a,b)` / `interpolateArray(a,b)` 用于普通数值数组 | `b` 是普通数组 → `genericArray`：逐通道 `number()` 闭包，返回普通 `Array` | 把**目标帧 `b`** 迁为 `Float64Array`（`a` 可保持普通数组，索引可读） | ✅ | 数学表达式与运算顺序相同，`t∈[0,1]` 结果等价；路由切到扁平核、返回 `Float64Array`。注意分派只看 `b` |
| 3 | 上面任一路径，迁移目标选 `Float32Array` | 扁平核；端点写入即 fp32 量化、输出写回再量化 | 两端统一 `Float32Array`，输出即 Float32 | 🟡 | 漂移 ~1e-6 相对量级（实测最大 7.4e-6 @±100 量程），坐标/网格视觉通常无差异；但**快照比对、单元测试精确断言、缓存键、数值回归基线会变**，需改容差 |
| 4 | 迁移目标为 `Uint8/Int8/…/Int32` 整型数组并直接用库存核 | 算术 f64，但结果写回时**截断+模** | 不建议直接迁；若通道本就是整数量化数据，改用浮点工作缓冲 + `quantizeClampedInto` 边界量化 | 🔴 | **明确改变画面**：分数 `t` 被阶梯化、截断方向偏差（`200.94→200`）、`t` 越界回绕（`260→4`）；若产品接受 8-bit 阶梯且全程 `t∈[0,1]`，可保留但应把规则写进规格并改 `Uint8ClampedArray` 或显式 round |
| 5 | 颜色/字节网格 `[r,g,b,a]` 迁 `Uint8ClampedArray` | 写入转换为 round+clamp | 可直接用，但建议边界量化 | 🟡 | 量化到 8-bit 是这类通道的原生语义，画面变化即"从连续小数变为字节阶梯"（在 8-bit 显示链路上通常本就如此）；注意与 `interpolateRgb` 的色彩空间/gamma 处理不是一回事，颜色动画应继续走 d3-color 路径或显式约定空间 |
| 6 | `a` 为 TypedArray、`b` 仍为普通数组的混合迁移 | `isNumberArray(b)=false` → `genericArray`，返回普通数组、逐通道闭包 | 两端（至少 `b`）统一为同一类 TypedArray | 🔁 | 否则拿不到扁平核性能与类型化输出，渲染器仍需转换；混合本身数值正确 |
| 7 | 把 `i(t)` 返回值 `push` 进历史数组 / 传给异步渲染 / 存入 state | 返回内部复用 `c`，下次调用覆盖 | 留存点改 `i(t).slice()`（`snapshotOf`）或用 `Timeline.snapshot` | 🔁 | **不改用法则历史帧全部 alias 到最后一次采样**（实测 5 帧全为末帧）；这是用法缺陷，迁移前后都存在，但时间轴需求下必须修 |
| 8 | `quantize(interpolateNumberArray(...), n)` 预生成关键帧 | n 个样本同为 `c` 引用，全等于 `t=1` | `quantize((t) => interp(t).slice(), n)` 或 `Timeline` 按时间 `snapshot` | 🔁 | 旧写法生成的"历史"拖回任意点都会跳到末帧；修复后各帧独立、内容正确 |
| 9 | `piecewise(interpolateNumberArray, frames)` 串联变长帧 | 段内正确、段间各用各的 `c`；输出长度跟随各段 `b` | 配合第 7 节 `NumberFrameTimeline`（显式时间戳/策略）或给每段配 `into` + 统一 capacity `out` | 🔁 | 数学动画不变；但帧长变化处有长度突变与新通道"终值出现"（4.2），需要 `ZERO/HOLD_B` 策略和渲染 stride 约定才能保证不花屏/不读陈旧槽 |
| 10 | 消费结果的代码使用 `Array.isArray`、`.push/.splice`、`JSON.stringify` 数组形态、`deepStrictEqual(r, [...])` | 旧结果是 `Array` | 边界处 `Array.from(r)` / `[...r]` / 自定义 TypedArray 序列化；断言用同类型或 `deepEqual(Array.from(r), expected)` | ✅（调用侧适配） | 动画数值不变；不改则类型判断/存档/测试失败（`JSON` 产出 `{"0":…}`） |
| 11 | 帧数据是 `DataView` 或带嵌套数组/对象的结构 | `DataView` → object 插值；嵌套结构由 `genericArray`/`object` 递归处理 | 数值网格需先扁平化为定长数值通道再迁 TypedArray | 🔁 | 顶层换成 TypedArray 后强制走扁平数值核，嵌套对象/数组元素会被当数值相乘，产生 NaN；这类帧不能按"数值数组"迁移 |
| 12 | 计划使用 `BigInt64Array/BigUint64Array` 承载通道 | 核在求值时抛 `TypeError` | 改用 `Float64Array`（或自定义 BigInt 整数插值核并自行处理转换） | 🔴 | 当前库完全不支持，调用即崩溃 |
| 13 | d3-transition / 每帧 `selection.attr(...)` 中调用插值器并立即应用 | 每次 `i(t)` 返回 `c`，当帧消费完 | 无需改动；类型数组结果可直接喂给支持 ArrayLike 的属性设置/Canvas/WebGL | ✅ | 原"即时消费"模式与复用缓冲契约天然契合，迁移后画面不变（Float64 情形） |
| 14 | 依赖 `interpolateArray(a,b)(0) === a` / `(1) === b` 的**引用同一**（而非深相等） | 数组核返回新建的 `c`（`b.slice()`），从不返回 `a/b` 本身；测试本就只用 `deepStrictEqual` | 不要依赖引用恒等；需要端点引用时自行保留原帧 | ✅（澄清） | 无画面影响；迁移不改变这一契约 |

---

## 9. 验证记录（可复现）

- 全量测试：

  ```bash
  npx vitest run
  #  Test Files  21 passed (21)
  #       Tests  149 passed (149)
  ```

  其中 `test/numberArray-test.js` 7 例全部通过；`npx eslint src` 退出码 0。

- 语义探针（一次性脚本，运行后已清理）确认：
  - 返回缓冲别名与 `quantize` 别名（第 6.1 节原始输出）；
  - 长度矩阵 6 组输出（第 4.1 节表格）与 `piecewise` 变长序列（第 4.2 节表格）；
  - 端点实时读取变异实验：`[5,10] → [549.5,10]`；
  - 六类存储的量化例证与漂移统计（第 5.2/5.3 节数字）；
  - 分派矩阵：`b` 为 TypedArray 才走扁平核且输出类型跟随 `b`；混合 `a` Typed/`b` 普通走 generic；DataView 走 object；BigInt 抛错。
- 适配层校验（临时脚本，断言全部通过后已清理）：
  - `interpolateNumberArrayInto` `HOLD_B` 对 200 随机帧对 × 7 个 `t` × Float64/Float32 共 1400 次，与库存核 `Array.from` 深相等且同存储逐元素 `===`；
  - `ZERO` 策略能清除池化缓冲的陈旧槽（`fill(999)` 后输出 `[5,10,0,0]`）；`DROP` 返回配对前缀；
  - `quantizeClampedInto(Float64[200.94,127.9,-64.896,260,-1,255.5])` → `Uint8[201,128,0,255,0,255]`（舍入+钳制正确）；
  - `NumberFrameTimeline` 的提交拷贝、复用 `out`、拖回一致性、`snapshot` 紧凑独立帧、`quantize+snapshotOf` 五帧独立且互不影响。

> 注：探针与校验脚本是为本次评估临时编写的，未纳入仓库；第 7 节收录的代码即为受校验版本。仓库源码与测试未作改动。

---

## 10. 风险清单与建议

1. **静默语义差异风险最高的是变长帧 + 池化缓冲**：库存核不做长度校验、不告警，尾部策略隐式；适配层必须把 `valid`/策略/帧布局版本变成显式契约，并补 4.2 那样的跨段测试。
2. **历史别名是时间轴功能的正确性前提**：任何 `interp(t)` 返回值留存路径都要克隆；建议在代码评审中把"数组插值结果不得跨调用持有"列为约定，或直接统一走 `Timeline.snapshot`。
3. **端点可变风险**：确认网格帧缓冲在提交后只读；采集线程、对象池、环形缓冲的复用时机要与历史生命周期对齐。
4. **精度选型按量程验收**：Float32 误差随通道量级增长（坐标、变换矩阵等大量级通道需单独评估）；需要严格回放/调试复现的历史主存用 Float64。
5. **整数量化显式化**：避免把"TypedArray 写入截断/回绕"当成插值特性；字节通道在边界用 round+clamp，并注意与颜色空间插值（d3-color）的语义边界。
6. **消费侧类型适配别遗漏**：`JSON.stringify`、`Array.isArray`、`.push`、严格深比较、依赖数组原型方法的第三方库（如部分 D3 插件期望 `Array`）；必要时在适配边界提供 `toPlainArray()` 视图或包装。
7. **异步上传/转移**：复用缓冲在 GPU 调用真正消费前不得被下一帧覆盖或 transfer；WebGL `bufferSubData` 通常在调用时拷贝入驱动，但 Worker/`OffscreenCanvas`/`postMessage` Transferable 路径需双缓冲。
8. **回滚策略**：适配层以包装方式接入时，保留旧 `interpolateArray` 路径作为开关；Float64 `HOLD_B` 双跑应零差异，可作为迁移正确性的自动门禁。
