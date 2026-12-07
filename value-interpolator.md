# 值插值器 `interpolate(a, b)` 的目标帧类型分派分析

> 代码基准：`src/value.js`（d3-interpolate 3.0.2，依赖 d3-color 3.1.1）
> 核心结论先行：**分派只看目标值 `b`，源值 `a` 从不参与分支选择**。`a` 仅在分支选定后被该分支的插值器按自身规则强制转换。

## 1. 分派入口与完整优先级链

`src/value.js:11-22` 的全部逻辑：

```js
export default function(a, b) {
  var t = typeof b, c;
  return b == null || t === "boolean" ? constant(b)
      : (t === "number" ? number
      : t === "string" ? ((c = color(b)) ? (b = c, rgb) : string)
      : b instanceof color ? rgb
      : b instanceof Date ? date
      : isNumberArray(b) ? numberArray
      : Array.isArray(b) ? genericArray
      : typeof b.valueOf !== "function" && typeof b.toString !== "function" || isNaN(b) ? object
      : number)(a, b);
}
```

注意末尾的 `(a, b)`：三元表达式只负责**选出插值器函数**，选出后统一以 `(a, b)` 调用。因此源值 `a` 对"走哪个分支"没有任何发言权。

按求值顺序，目标帧 `b` 的优先级如下（高 → 低，命中即停）：

| 优先级 | 目标 `b` 的判定条件 | 选中的插值器 | 判定位置 |
|---|---|---|---|
| 0 | `b == null`（`null` 或 `undefined`），或 `typeof b === "boolean"` | `constant(b)` | value.js:13 |
| 1 | `typeof b === "number"`（含 `NaN`） | `number` | value.js:14 |
| 2a | `typeof b === "string"` 且 `color(b)` 解析为颜色 | `rgb`（`b` 被替换成颜色对象） | value.js:15 |
| 2b | `typeof b === "string"` 但不是颜色 | `string` | value.js:15 |
| 3 | 颜色对象（`b instanceof color`，如 `rgb(...)`、`hsl(...)`） | `rgb` | value.js:16 |
| 4 | `b instanceof Date` | `date` | value.js:17 |
| 5 | `isNumberArray(b)`：`ArrayBuffer.isView(b) && !(b instanceof DataView)`，即类型化数组 | `numberArray` | value.js:18, numberArray.js:12-14 |
| 6 | `Array.isArray(b)`：普通数组 | `genericArray`（经 `array.js` 递归分派） | value.js:19 |
| 7a | 无 `valueOf`/`toString` 方法（典型：`Object.create(null)`） | `object` | value.js:20 左半 |
| 7b | 或 `isNaN(b)` 为真（普通对象、正则、函数、不可数值化包装对象……） | `object` | value.js:20 右半 |
| 8 | 兜底：可数值化的对象（`new Number(2)`、`new String("2")` 等） | `number` | value.js:21 |

### 两个容易被忽略的短路细节

1. **优先级 0 在所有 `typeof` 检查之前**。`b == null` 直接短路，源值 `a` 甚至不会被读取。实验中把一个属性访问即抛错的 Proxy 作为 `a`、`null` 作为 `b`，插值器照常返回 `null`，Proxy 从未被触碰。
2. **优先级 7 的 `||` 依赖 `&&` 短路才安全**。对 `Object.create(null)` 而言 `valueOf`/`toString` 均为 `undefined`，左半表达式为真后直接短路，**不会执行 `isNaN(b)`**——裸调 `isNaN(Object.create(null))` 在 Node 中会抛 `TypeError: Cannot convert object to primitive value`。源码的写法恰好规避了这个坑（value.js:20）。

## 2. 同一源值如何因目标类型不同而进入不同分支（三类以上目标值）

以**同一个源值 `a = 42`** 为例，仅更换目标 `b`，实测输出（Node 24，t = 0.5）：

| 目标 `b` | `typeof b` / 判定 | 命中分支 | `interpolate(42, b)(0.5)` 的结果 |
|---|---|---|---|
| `100` | number | `number`：`+a` 后线性插值 | `71`（数值） |
| `"100px"` | string，`color()` 返回 `null` | `string`：正则抽取数字做数值插值再拼回模板 | `"71px"`（字符串） |
| `"red"` | string，`color("red")` 命中命名色 | `rgb`：源经 `colorRgb(42)` 转换，通道含 NaN | `"rgb(255, 0, 0)"`（颜色字符串） |
| `rgb("blue")` | object，`instanceof color` | `rgb` | `"rgb(0, 0, 255)"` |
| `new Date(1000)` | object，`instanceof Date` | `date`：`+a`、`+b` 后按毫秒插值，返回同一个可变 `Date` | `Date(521)` |
| `Float64Array.of(1, 2)` | ArrayBuffer 视图且非 DataView | `numberArray`：源无 `length`，交集长度为 NaN、插值循环零次，原样返回 `b` 的副本 | `Float64Array [1, 2]` |
| `new DataView(new ArrayBuffer(8))` | ArrayBuffer 视图**但是 DataView**，被 `isNumberArray` 排除 | 一路落到 `object` | 普通对象 `{}`（详见第 4 节） |
| `{x: 1}` | object，`isNaN` 为真 | `object`：`a` 被替换成 `{}` 递归 | `{ x: 1 }` |
| `null` / `undefined` / `true` | nullish / boolean | `constant`：与 t 无关 | 恒为 `null` / `undefined` / `true` |

再补一组以**字符串源 `"1"`** 为对照的实验，证明源值"长得像什么"不重要：

- `interpolate("1", "2")(0.5)` → `"1.5"`（目标是字符串 → string 分支，输出仍是字符串，不会因为内容是数字就走 number）；
- `interpolate("2", 4)(0.5)` → `3`（目标是数值 → number 分支，源被 `+a` 隐式转换）；
- `interpolate("1970-…500Z", new Date(0))(0.5)` → `Date(NaN)`（目标是 Date → date 分支，但源字符串无法被 `+a` 转成合法时间戳，退化出 Invalid Date）。

## 3. 源值可转换、但目标值类型改变时的优先级规则

规则可以概括为一句话：**目标类型是唯一开关，源值只做"尽力转换"，转换失败不回退分支，只产生 NaN/空值等退化结果。**

### 3.1 包装对象：目标是对象也可能走 number 分支

`new Number(2)`、`new String("2")` 的 `typeof` 是 `"object"`，会越过前面所有分支，直到 value.js:20：它们的 `valueOf`/`toString` 都是函数且 `isNaN(b) === false`，于是落到兜底的 **number 分支**：

- `interpolate(1, new Number(2))(0.5)` → `1.5`
- `interpolate(1, new String("2"))(0.5)` → `1.5`

反之，`{valueOf: () => NaN}` 虽有数值接口但结果不可数值化（`isNaN` 为真），改走 **object 分支**。

### 3.2 颜色字符串：color() 解析成功的优先级高于普通 string

value.js:15 先尝试 `color(b)`：

- `"100"`、`"100px"` 无法被 d3-color 的颜色正则识别 → `color()` 返回 `null` → string 分支；
- `"red"`、`"#f00"`、`"rgb(...)"`、`"transparent"` 解析成功 → 立即切换到 rgb 分支，且局部变量 `b` 被替换成颜色对象。

此时**源值不再按字符串处理**，而是交给 `colorRgb(a)`（rgb.js:10）。若源是数值 `100`，颜色解析得到 NaN 通道，插值结果在 t=1 处仍精确等于目标色（如 `rgb(255, 0, 0)`），但中间帧是无效颜色——这是"目标决定分支、源转换失败不报错"的典型表现。

### 3.3 各分支对源值的转换方式（源转换责任表）

| 分支 | 源值转换 | 转换失败的表现 |
|---|---|---|
| `number`（number.js:2） | `a = +a, b = +b` 一元加号 | 返回 NaN，不抛错（如对象源 `{x:1}` → 数值目标 `2`，结果 NaN） |
| `date`（date.js:3） | 同样 `+a, +b`，按毫秒线性插值 | Invalid Date（`Date(NaN)`），见 3.1 节字符串日期示例 |
| `rgb`（rgb.js:10） | `colorRgb(a)`，内部 `color(a + "")` | NaN 颜色通道，输出 `rgb(NaN, …)` 风格的无效色 |
| `string`（string.js:28） | `a = a + "", b = b + ""` 强制字符串化 | 找不到成对数字时退化为恒返回 `b` 的常量（见第 4 节） |
| `numberArray`（numberArray.js:3） | 按 `Math.min(b.length, a.length)` 取交集长度 | 源为标量时 `a.length` 为 `undefined`，n 得到 `NaN`，`i < NaN` 永不成立、循环零次执行，输出 `b.slice()` 的副本（不抛错） |
| `genericArray`（array.js:10-11） | 按下标递归 `value(a[i], b[i])` | 源为标量时 `na` 同样得到 NaN，但紧接着 `new Array(NaN)` **抛 `RangeError: Invalid array length`** |
| `object`（object.js:8） | `a` 非对象时整体替换为 `{}` | 源的键全部丢失，输出只含 `b` 的结构 |

注意 numberArray 与 genericArray 对"标量源"的**不对称容错**：类型化数组目标静默返回副本，普通数组目标直接抛错——这是目标驱动设计下一个真实的兼容性坑。

### 3.4 BigInt / Symbol 等不可强制转换的原始类型

目标是 BigInt（`typeof "bigint"`）或 Symbol（`typeof "symbol"`）时，前 8 个条件全部不匹配，最终落到兜底 number 分支，`+b` 立即抛 `TypeError`（`Cannot convert a BigInt/Symbol value to a number`）。分派本身不认识这两种类型，错误延迟到插值器构造阶段才暴露。

## 4. 不可插值目标的退化行为

"不可插值"分三个层次，退化方式各不相同：

### 4.1 显式常量退化（设计如此）：null / undefined / boolean

value.js:13 直接返回 `constant(b)`（constant.js: `x => () => x`）。插值函数对任何 `t`（0、0.5、1）都原样返回目标值，**源值和时间参数双双被忽略**。动画曲线经过这些关键帧时表现为"瞬切"而非渐变。

### 4.2 DataView：被 numberArray 显式排除后退化到 object

这是本版本最关键的退化路径。`isNumberArray`（numberArray.js:12-14）刻意写成：

```js
export function isNumberArray(x) {
  return ArrayBuffer.isView(x) && !(x instanceof DataView);
}
```

DataView 是 ArrayBuffer 视图，本会满足 `ArrayBuffer.isView`，但它**没有 `slice()` 方法、也没有数值索引语义**；若进入 numberArray，numberArray.js:4 的 `b.slice()` 会立刻抛 `b.slice is not a function`。排除后 DataView 依次错过 Date、isNumberArray、`Array.isArray`（DataView 不是普通数组）两道关口，落到 object 分支：

- object.js:11 的 `for (k in b)` 枚举不出任何自有可枚举属性（DataView 的 `buffer`/`byteOffset`/`byteLength` 都在原型上）→ 插值表 `i` 为空；
- 实测 `interpolate(dv1, dv2)(0.5)` 返回一个**全新的普通空对象 `{}`**，不是 DataView，底层缓冲区数据全部丢失，且对任意 `t` 输出恒定。

即：**不崩溃，但静默丢失类型与数据**。对照之下，同被 `ArrayBuffer.isView` 认可的 `Uint8Array` 等类型化数组正常走 numberArray，并保留目标的构造类型（实测输出仍是 `Uint8Array` 实例，见 numberArray-test.js:23-28）。

### 4.3 字符串无数字可配对：string 分支内部的常量退化

string.js:57-59 对扫描结果做了区分：

- 目标串中没有任何数字（如 `"bar"`），或数字与源完全相同 → 返回 `zero(b)`，恒输出整个目标串（`interpolate("foo","bar")(0.5) === "bar"`）；
- 只有一对不相同的数字 → `one(...)` 包一层字符串化的数值插值器；
- 多对数字 → 模板拼接，逐对插值后 `join("")`。

### 4.4 object 分支的键级退化

object.js 对目标键逐个处理：源中不存在的键直接复制为常量（`c[k] = b[k]`），共有键才递归建立插值器；源独有的键直接丢弃。嵌套对象因此天然支持"逐键按目标类型再分派"，例如：

```js
interpolate({n: 0, c: "red"}, {n: 2, c: "blue"})(0.5)
// => { n: 1, c: "rgb(128, 0, 128)" }  —— n 走 number，c 走 rgb
```

## 5. 目标驱动分派对动画系统兼容性的影响

d3 动画（d3-transition 等）的工作方式是在每个关键帧对相邻 `(a, b)` 调用 `interpolate(a, b)`，本模块的 `piecewise`（piecewise.js:6）也是同样模式：`I[i] = interpolate(v, v = values[++i])`。目标驱动的设计带来明确的收益与边界：

### 5.1 收益

1. **关键帧无需声明类型**。同一通道可以混写 `[0, "100px", "red"]`，每一段按右侧关键帧自动选择 number / string / rgb 插值器（实测 t=0.25 得 `"50px"`，t=0.75 得颜色串），动画 API 因此接受任意 JSON 风格的关键帧值。
2. **输出类型向目标帧收敛**。t=1 时所有分支都精确产出 `b` 的形态（数值、颜色字符串、Date、目标构造类型的类型化数组），关键帧落点可信，首尾精确性有测试保证（如 numberArray-test.js:34-38）。
3. **异构对象自动递归**。嵌套对象、对象数组无需自定义插值器，object/genericArray 内部重新进入 `value()`，把分派下沉到每个叶子值。

### 5.2 兼容性边界与风险

1. **跨段类型切换产生输出类型跳变**。相邻关键帧类型不同时，分段插值器的返回类型在段边界瞬间改变（数值 → 字符串 → 颜色），依赖返回值做算术或 DOM 属性赋值的下游代码必须容忍类型变化。
2. **源/目标类型不匹配时的行为不对称**：可数值化源静默产出 NaN（number/date/rgb）、标量源遇普通数组目标直接抛 RangeError、遇类型化数组目标却静默返回副本（见 3.3）。调用方无法仅靠类型签名预测结果。
3. **null/boolean/DataView 关键帧不可渐变**。前两者恒等切换，DataView 退化为空普通对象且丢失缓冲数据——把二进制缓冲视图放入关键帧不会报错，但动画效果与预期完全不同。
4. **BigInt/Symbol 无插值支持**，在构造插值器时即抛 TypeError，无法作为关键帧值使用。
5. **颜色判定耦合 d3-color 版本**。string → rgb 的提升完全依赖 `color(b)` 的解析能力（d3-color 3.1.1 中 `color()` 先 `format + ""` 再走一组严格正则，无法识别则返回 null）。升级/降级 d3-color 会改变哪些字符串被识别为颜色，从而改变同一关键帧序列的分派结果；本分支随 "update d3-color" 提交同时引入 DataView 排除，正是这一耦合面的维护点。
6. **实例判断依赖原型链**。`b instanceof color`、`b instanceof Date` 要求目标来自同一 realm 且原型未被替换；跨 iframe/虚拟机的对象可能错过 rgb/date 分支而滑向 object 兜底。

### 5.3 给动画接入方的实践要点

- 关键帧类型保持稳定可获得最平滑的结果；必须混类型时，在段边界自行处理输出类型切换。
- 需要渐变的布尔/空值关键帧，应在上层映射为数值（0/1）或带数字的字符串，不要直接传入。
- 不要用 DataView 承载动画数据；需要缓冲插值时使用 `Float32Array`/`Uint8Array` 等类型化数组。
- 自定义类若希望按数值插值，实现返回有限数的 `valueOf()`（并确保 `isNaN(b) === false`）；否则会被当作普通对象逐键插值。

## 附：验证方式

- 全部结论由针对 `src/value.js` 的探针脚本实测得到（Node v24.14.1），覆盖 9 种目标类型对同一源值的分派、DataView 退化、短路求值与 piecewise 混合关键帧。
- 仓库自带测试基线：`vitest run` 共 21 个测试文件、149 个用例全部通过；分派相关用例见 `test/value-test.js` 与 `test/numberArray-test.js`。
