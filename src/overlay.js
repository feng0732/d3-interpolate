// A retimeable date-overlay track for edited time-lapse footage.
//
// The caller describes capture-date keyframes in material time and a list of
// clips that map material intervals to output intervals. The track then answers
// pure queries of the form frame(f) -> {date, materialTime, opacity, svg, ...}.
//
// Date and subtitle position are sampled in material time, so reversing or
// freezing a clip preserves their meaning. Opacity is sampled in output
// progress, so fades keep moving forward along the finished edit. All output
// is a deterministic function of the output frame number alone; there is no
// sampling state, and the description is copied when the track is created.

var MAX_DATE = 8640000000000000; // ECMAScript maximum time value (ms)

var ATTRIBUTE_NAMES = [
  ["fontFamily", "font-family"],
  ["fontSize", "font-size"],
  ["fontWeight", "font-weight"],
  ["fontStyle", "font-style"],
  ["fill", "fill"],
  ["stroke", "stroke"],
  ["strokeWidth", "stroke-width"],
  ["strokeOpacity", "stroke-opacity"],
  ["textAnchor", "text-anchor"],
  ["dominantBaseline", "dominant-baseline"],
  ["alignmentBaseline", "alignment-baseline"],
  ["letterSpacing", "letter-spacing"],
  ["wordSpacing", "word-spacing"],
  ["paintOrder", "paint-order"],
  ["fontVariant", "font-variant"],
  ["fontStretch", "font-stretch"]
];

var DEFAULT_STYLE = {
  fontFamily: "sans-serif",
  fill: "#ffffff",
  stroke: "rgba(0, 0, 0, 0.65)",
  paintOrder: "stroke",
  textAnchor: "middle",
  dominantBaseline: "alphabetic"
};

var RESERVED_ATTRIBUTES = {
  "opacity": true,
  "x": true,
  "y": true,
  "width": true,
  "height": true,
  "viewBox": true,
  "xmlns": true
};

for (var a = 0; a < ATTRIBUTE_NAMES.length; ++a) RESERVED_ATTRIBUTES[ATTRIBUTE_NAMES[a][1]] = true;

export default function retimedDateOverlay(description, clips, options) {
  var settings;

  // Also accept retimedDateOverlay(captureKeyframes, clips, options).
  if (Array.isArray(description)) {
    settings = {};
    settings.capture = description;
    settings.clips = clips;
    if (options !== null && typeof options === "object") {
      for (var key in options) {
        if (Object.prototype.hasOwnProperty.call(options, key)) settings[key] = options[key];
      }
    }
  } else {
    settings = description;
  }

  if (settings === null || typeof settings !== "object") {
    throw new Error("retimedDateOverlay: expected a description object");
  }

  var capture = normalizeCapture(single(settings, "capture", "keyframes", "dates",
          "captureKeyframes", "captureDates", "dateKeyframes")),
      normalizedClips = normalizeClips(single(settings, "clips", "shots", "segments", "cuts")),
      rate = normalizeRate(settings.rate === undefined
          ? (settings.frameRate === undefined ? settings.fps : settings.frameRate)
          : settings.rate),
      size = normalizeSize(settings),
      width = size.width,
      height = size.height,
      style = normalizeStyle(settings.style === undefined ? settings.subtitle
          : settings.style, width, height),
      numerator = rate.numerator,
      denominator = rate.denominator,
      duration = normalizedClips[normalizedClips.length - 1].outputOut,
      frameCount = frameAtOrAfter(duration, numerator, denominator),
      starts = new Array(normalizedClips.length),
      ends = new Array(normalizedClips.length);

  // Any material time sampled by a clip is between its interval endpoints, so
  // checking those endpoints proves every frame's capture date is representable
  // before the first subtitle is delivered.
  for (var c = 0; c < normalizedClips.length; ++c) {
    captureDateAt(capture, normalizedClips[c].materialIn);
    captureDateAt(capture, normalizedClips[c].materialOut);
  }

  // Each clip owns frames [start_i, start_{i+1}). The last clip owns the
  // remaining frames < frameCount. This gives every output frame exactly one
  // clip even when a junction falls between frames.
  for (var i = 0; i < normalizedClips.length; ++i) {
    starts[i] = frameAtOrAfter(normalizedClips[i].outputIn, numerator, denominator);
    if (i > 0 && starts[i] < starts[i - 1]) starts[i] = starts[i - 1];
  }
  for (var j = 0; j < normalizedClips.length; ++j) {
    ends[j] = j + 1 < normalizedClips.length ? starts[j + 1] : frameCount;
  }

  function frame(frame) {
    if (typeof frame !== "number" || !isFinite(frame) || Math.floor(frame) !== frame) {
      throw new TypeError("retimedDateOverlay.frame: frame must be an integer");
    }
    if (frame < 0 || frame >= frameCount) {
      throw new RangeError("retimedDateOverlay.frame: frame " + frame
          + " is outside [0, " + frameCount + ")");
    }

    // Clip ownership is decided by integer frame ranges. A frame at a clip
    // junction therefore has exactly one owner, and segmented exports get the
    // same answer as a whole-timeline export.
    var clipIndex = normalizedClips.length - 1;
    while (clipIndex > 0 && frame < starts[clipIndex]) --clipIndex;
    var clip = normalizedClips[clipIndex],
        outputTime = frame * denominator / numerator,
        outLength = clip.outputOut - clip.outputIn,
        // Progress follows the clip’s own played frames, so a fade keeps moving
        // forward along the finished edit even when the material plays
        // backwards or is frozen, and its 0 and 1 endpoints land on the clip’s
        // first and last delivered frames. A clip that owns a single frame has
        // no play span and reports progress 0.
        owned = ends[clipIndex] - starts[clipIndex],
        progress = owned <= 1 ? 0 : (frame - starts[clipIndex]) / (owned - 1),
        // Material time uses the continuous mapping so dates stay continuous
        // across frame-rate-dependent cuts; it is not clamped to the interval.
        materialTime = clip.materialIn + (outputTime - clip.outputIn) / outLength
            * (clip.materialOut - clip.materialIn),
        captureTime = captureDateAt(capture, materialTime),
        date = new Date(captureTime),
        iso = date.toISOString(),
        ctx = context(frame, outputTime, materialTime, progress, captureTime, iso,
            clipIndex, clip, width, height),
        opacity = clipOpacityAt(clip.opacity, progress, ctx),
        position = positionAt(style.position, materialTime, ctx),
        text = textAt(style, captureTime, iso, ctx),
        svg = renderSvg(width, height, style.attributes, position.x, position.y,
            opacity, text),
        placement = Object.freeze({x: position.x, y: position.y});

    return Object.freeze({
      frame: frame,
      time: outputTime,
      outputTime: outputTime,
      clip: clipIndex,
      clipIndex: clipIndex,
      clipLabel: clip.label,
      materialTime: materialTime,
      progress: progress,
      opacity: opacity,
      captureTime: captureTime,
      date: date,
      iso: iso,
      utc: iso,
      text: text,
      svg: svg,
      subtitle: svg,
      x: position.x,
      y: position.y,
      position: placement,
      width: width,
      height: height
    });
  }

  // frames([start,] [count]) or frames({start, end}) or frames([start, end]),
  // with end exclusive. A segment export returns the very same records as the
  // whole export for the same global frame numbers.
  function frames(start, count) {
    if (start !== undefined && typeof start === "object") {
      var bounds = start;
      if (Array.isArray(bounds)) {
        start = bounds[0];
        count = bounds[1] - start;
      } else {
        count = (bounds.end === undefined ? frameCount : bounds.end) - (bounds.start || 0);
        start = bounds.start || 0;
      }
    }
    if (start === undefined) start = 0;
    if (typeof start !== "number" || !isFinite(start) || Math.floor(start) !== start
        || start < 0) {
      throw new TypeError("retimedDateOverlay.frames: start must be a non-negative integer");
    }
    if (count === undefined) count = frameCount - start;
    if (typeof count !== "number" || !isFinite(count) || Math.floor(count) !== count
        || count < 0) {
      throw new TypeError("retimedDateOverlay.frames: count must be a non-negative integer");
    }
    if (start + count > frameCount) {
      throw new RangeError("retimedDateOverlay.frames: requested frames outside [0, "
          + frameCount + ")");
    }
    var result = new Array(count);
    for (var i = 0; i < count; ++i) result[i] = frame(start + i);
    return result;
  }

  // The track is callable (like an interpolator) and also exposes the same
  // query as named methods. Everything is derived from the output frame number,
  // so call order cannot affect the answer.
  function track(value) {
    return frame(value);
  }

  track.frame = frame;
  track.at = frame;
  track.sample = frame;
  track.frameAt = frame;
  track.frames = frames;
  track.svg = function(value) { return frame(value).svg; };
  track.svgAt = track.svg;
  track.subtitle = track.svg;
  track.markup = track.svg;
  track.date = function(value) { return frame(value).date; };
  track.dateAt = track.date;
  track.captureTime = function(value) { return frame(value).captureTime; };
  track.captureDate = track.date;
  track.utc = function(value) { return frame(value).iso; };
  track.utcAt = track.utc;
  track.materialTime = function(value) { return frame(value).materialTime; };
  track.outputTime = function(value) { return frame(value).outputTime; };
  track.progress = function(value) { return frame(value).progress; };
  track.opacity = function(value) { return frame(value).opacity; };
  track.alpha = track.opacity;
  track.sampleRange = frames;
  track.range = function(start, end) {
    return frames(start, end - start);
  };
  track.rangeOf = function(index) {
    if (typeof index !== "number" || Math.floor(index) !== index
        || index < 0 || index >= normalizedClips.length) {
      throw new RangeError("retimedDateOverlay.rangeOf: clip index " + index
          + " is outside [0, " + normalizedClips.length + ")");
    }
    return {start: starts[index], end: ends[index], count: ends[index] - starts[index]};
  };
  track.clipCount = normalizedClips.length;
  track.frameCount = frameCount;
  track.duration = duration;
  track.rate = Object.freeze({numerator: numerator, denominator: denominator});
  track.frameRate = track.rate;
  track.width = width;
  track.height = height;
  track.fps = numerator / denominator;
  return Object.freeze(track);
}

// Returns the first defined property among the given aliases.
function single(object, ...names) {
  for (var i = 0; i < names.length; ++i) {
    if (object[names[i]] !== undefined) return object[names[i]];
  }
  return undefined;
}

function normalizeCapture(capture) {
  if (capture !== null && typeof capture === "object" && !Array.isArray(capture)
      && Array.isArray(capture.times) && Array.isArray(capture.dates)) {
    if (capture.times.length !== capture.dates.length) {
      throw new Error("retimedDateOverlay: capture times and dates must have equal length");
    }
    var pairs = new Array(capture.times.length);
    for (var p = 0; p < pairs.length; ++p) {
      pairs[p] = [capture.times[p], capture.dates[p]];
    }
    capture = pairs;
  }
  if (!Array.isArray(capture) || capture.length === 0) {
    throw new Error("retimedDateOverlay: capture must be a non-empty array of date keyframes");
  }
  var times = new Array(capture.length),
      dates = new Array(capture.length),
      i, time, date, value;
  for (i = 0; i < capture.length; ++i) {
    var keyframe = capture[i];
    if (Array.isArray(keyframe)) {
      time = keyframe[0];
      date = keyframe[1];
    } else if (keyframe !== null && typeof keyframe === "object") {
      time = keyframe.time === undefined
          ? (keyframe.at === undefined
            ? (keyframe.materialTime === undefined ? keyframe.t : keyframe.materialTime)
            : keyframe.at)
          : keyframe.time;
      date = keyframe.date === undefined ? keyframe.captureDate : keyframe.date;
      if (date === undefined) date = keyframe.timestamp;
      if (date === undefined) date = keyframe.value;
    } else {
      throw new Error("retimedDateOverlay: capture keyframe " + i + " must be an object");
    }
    if (typeof time !== "number" || !isFinite(time)) {
      throw new Error("retimedDateOverlay: capture keyframe " + i + " has a non-finite time");
    }
    if (i > 0 && time <= times[i - 1]) {
      throw new Error("retimedDateOverlay: capture keyframe times must be strictly increasing"
          + " (keyframe " + i + ")");
    }
    value = dateValue(date);
    if (value === null) {
      throw new Error("retimedDateOverlay: capture keyframe " + i + " has an unrepresentable date");
    }
    times[i] = time;
    dates[i] = value;
  }
  return {times: times, dates: dates};
}

function dateValue(date) {
  var value;
  if (date instanceof Date) {
    value = date.getTime();
  } else if (typeof date === "number") {
    value = date;
  } else if (typeof date === "string") {
    value = new Date(date).getTime();
  } else {
    return null;
  }
  if (typeof value !== "number" || !isFinite(value)) return null;
  value = Math.round(value);
  return Math.abs(value) > MAX_DATE ? null : value;
}

function normalizeClips(clips) {
  if (!Array.isArray(clips) || clips.length === 0) {
    throw new Error("retimedDateOverlay: clips must be a non-empty array");
  }
  var result = new Array(clips.length),
      previousOutput = 0,
      i;
  for (i = 0; i < clips.length; ++i) {
    var clip = clips[i];
    if (Array.isArray(clip)) {
      if (clip.length < 4) {
        throw new Error("retimedDateOverlay: clip " + i
            + " must be [materialIn, materialOut, outputIn, outputOut]");
      }
      clip = {material: [clip[0], clip[1]], output: [clip[2], clip[3]]};
    }
    if (clip === null || typeof clip !== "object") {
      throw new Error("retimedDateOverlay: clip " + i + " must be an object");
    }
    var material = interval(clip.material === undefined
            ? (clip.source === undefined ? clip.input : clip.source)
            : clip.material),
        output = interval(clip.output === undefined
            ? (clip.target === undefined ? clip.timeline : clip.target)
            : clip.output);
    if (material === null) {
      material = flatInterval(clip, ["materialIn", "materialOut"],
          ["materialStart", "materialEnd"],
          ["sourceIn", "sourceOut"], ["sourceStart", "sourceEnd"],
          ["inputIn", "inputOut"], ["inputStart", "inputEnd"]);
    }
    if (output === null) {
      output = flatInterval(clip, ["outputIn", "outputOut"],
          ["outputStart", "outputEnd"],
          ["targetIn", "targetOut"], ["targetStart", "targetEnd"],
          ["timelineIn", "timelineOut"], ["timelineStart", "timelineEnd"]);
    }
    if (material === null) {
      throw new Error("retimedDateOverlay: clip " + i + " must have a material interval");
    }
    if (output === null) {
      throw new Error("retimedDateOverlay: clip " + i + " must have an output interval");
    }
    var materialIn = material[0],
        materialOut = material[1],
        outputIn = output[0],
        outputOut = output[1];
    if (typeof materialIn !== "number" || !isFinite(materialIn)
        || typeof materialOut !== "number" || !isFinite(materialOut)) {
      throw new Error("retimedDateOverlay: clip " + i + " has a non-finite material interval");
    }
    if (typeof outputIn !== "number" || !isFinite(outputIn)
        || typeof outputOut !== "number" || !isFinite(outputOut)) {
      throw new Error("retimedDateOverlay: clip " + i + " has a non-finite output interval");
    }
    if (outputIn >= outputOut) {
      throw new Error("retimedDateOverlay: clip " + i + " must have a positive output duration");
    }
    if (i === 0) {
      if (Math.abs(outputIn) > timeTolerance(0)) {
        throw new Error("retimedDateOverlay: the first clip must start at output time 0");
      }
    } else if (Math.abs(outputIn - previousOutput) > timeTolerance(previousOutput)) {
      throw new Error("retimedDateOverlay: clips " + (i - 1) + " and " + i
          + " overlap or leave a gap at output time " + previousOutput);
    }
    outputIn = i === 0 ? 0 : previousOutput; // exact endpoints after tolerance check
    var opacity = clip.opacity;
    if (opacity === undefined) {
      // fade: [seconds, seconds] is shorthand for fadeIn/fadeOut; a nested
      // array is still read as opacity keyframes.
      if (Array.isArray(clip.fade) && clip.fade.length === 2
          && typeof clip.fade[0] === "number" && typeof clip.fade[1] === "number") {
        opacity = fadeKeyframes(clip.fade[0], clip.fade[1], outputOut - outputIn, i);
      } else if (clip.fade !== undefined) {
        opacity = clip.fade;
      }
    }
    if (opacity === undefined && (clip.fadeIn !== undefined || clip.fadeOut !== undefined)) {
      opacity = fadeKeyframes(clip.fadeIn, clip.fadeOut, outputOut - outputIn, i);
    }
    result[i] = {
      materialIn: materialIn,
      materialOut: materialOut,
      outputIn: outputIn,
      outputOut: outputOut,
      opacity: normalizeOpacity(opacity, i),
      label: clip.label
    };
    previousOutput = outputOut;
  }
  return result;
}

// A tiny relative tolerance so that arithmetic like 3 * (1 / 3) does not look
// like a gap, while a deliberate overlap or gap still fails loudly.
function clamp(value) {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function timeTolerance(value) {
  return Number.EPSILON * Math.max(1, Math.abs(value)) * 8;
}

// Reads a pair of differently named numeric properties from a clip.
function flatInterval(object, ...pairs) {
  for (var i = 0; i < pairs.length; ++i) {
    var a = object[pairs[i][0]], b = object[pairs[i][1]];
    if (a !== undefined && b !== undefined) return [a, b];
  }
  return null;
}

// Accepts [in, out], {in, out} or {start, end}; returns a fresh [in, out] pair.
function interval(value) {
  if (Array.isArray(value) && value.length === 2) return [value[0], value[1]];
  if (value !== null && typeof value === "object") {
    if (typeof value.in === "number" || typeof value.out === "number") {
      return [value.in, value.out];
    }
    if (typeof value.start === "number" || typeof value.end === "number") {
      return [value.start, value.end];
    }
  }
  return null;
}

// Turns fadeIn/fadeOut durations (in output seconds) into opacity keyframes
// expressed as progress through the clip. A fade that does not fit the clip is
// a conflicting arrangement, so it is rejected before any subtitle exists.
function fadeKeyframes(fadeIn, fadeOut, outLength, index) {
  fadeIn = fadeIn === undefined ? 0 : fadeIn;
  fadeOut = fadeOut === undefined ? 0 : fadeOut;
  if (typeof fadeIn !== "number" || !isFinite(fadeIn) || fadeIn < 0) {
    throw new Error("retimedDateOverlay: clip " + index + " fadeIn must be a non-negative number");
  }
  if (typeof fadeOut !== "number" || !isFinite(fadeOut) || fadeOut < 0) {
    throw new Error("retimedDateOverlay: clip " + index + " fadeOut must be a non-negative number");
  }
  if (fadeIn + fadeOut > outLength + timeTolerance(outLength)) {
    throw new Error("retimedDateOverlay: clip " + index + " fadeIn + fadeOut exceed"
        + " its output duration");
  }
  var keys = [];
  if (fadeIn > 0) keys.push([0, 0]);
  if (fadeIn > 0) keys.push([Math.min(1, fadeIn / outLength), 1]);
  if (fadeOut > 0) keys.push([Math.max(0, 1 - fadeOut / outLength), 1]);
  if (fadeOut > 0) keys.push([1, 0]);
  if (keys.length === 0) return 1;
  // Repeated progress values (a full-clip fade in and out) collapse to the
  // later keyframe, which keeps the key list strictly increasing.
  var at = [], values = [];
  for (var i = 0; i < keys.length; ++i) {
    if (at.length > 0 && keys[i][0] <= at[at.length - 1]) {
      at[at.length - 1] = keys[i][0];
      values[values.length - 1] = keys[i][1];
    } else {
      at.push(keys[i][0]);
      values.push(keys[i][1]);
    }
  }
  return at.map(function(a, i) { return [a, values[i]]; });
}

function normalizeOpacity(opacity, index) {
  if (opacity === undefined || opacity === null) {
    return {kind: "constant", value: 1};
  }
  if (typeof opacity === "number") {
    if (!isFinite(opacity) || opacity < 0 || opacity > 1) {
      throw new Error("retimedDateOverlay: clip " + index
          + " opacity must be a finite number in [0, 1]");
    }
    return {kind: "constant", value: opacity};
  }
  if (typeof opacity === "function") {
    return {kind: "function", value: opacity};
  }
  if (Array.isArray(opacity)) {
    if (opacity.length === 0) {
      throw new Error("retimedDateOverlay: clip " + index + " opacity keyframes are empty");
    }
    var at = new Array(opacity.length),
        values = new Array(opacity.length),
        i;
    for (i = 0; i < opacity.length; ++i) {
      var keyframe = opacity[i],
          progress, value;
      if (Array.isArray(keyframe)) {
        progress = keyframe[0];
        value = keyframe[1];
      } else if (keyframe !== null && typeof keyframe === "object") {
        progress = keyframe.at;
        value = keyframe.value;
      } else {
        throw new Error("retimedDateOverlay: clip " + index
            + " opacity keyframe " + i + " must be an object");
      }
      if (typeof progress !== "number" || !isFinite(progress)
          || progress < 0 || progress > 1) {
        throw new Error("retimedDateOverlay: clip " + index
            + " opacity keyframe " + i + " progress must be in [0, 1]");
      }
      if (i > 0 && progress <= at[i - 1]) {
        throw new Error("retimedDateOverlay: clip " + index
            + " opacity keyframe progress must be strictly increasing");
      }
      if (typeof value !== "number" || !isFinite(value) || value < 0 || value > 1) {
        throw new Error("retimedDateOverlay: clip " + index
            + " opacity keyframe " + i + " value must be in [0, 1]");
      }
      at[i] = progress;
      values[i] = value;
    }
    return {kind: "keys", at: at, values: values};
  }
  throw new Error("retimedDateOverlay: clip " + index + " opacity must be a number, function,"
      + " or keyframe array");
}

function normalizeRate(rate) {
  var numerator, denominator;
  if (rate === undefined || rate === null) {
    numerator = 24;
    denominator = 1;
  } else if (typeof rate === "number") {
    if (!isFinite(rate) || rate <= 0) {
      throw new Error("retimedDateOverlay: rate must be a positive finite number");
    }
    numerator = rate;
    denominator = 1;
  } else {
    if (Array.isArray(rate)) {
      numerator = rate[0];
      denominator = rate[1] === undefined ? 1 : rate[1];
    } else if (typeof rate === "string") {
      var parts = rate.split(/\s*[/:]\s*/);
      numerator = +parts[0];
      denominator = parts.length > 1 ? +parts[1] : 1;
    } else if (typeof rate === "object") {
      numerator = rate.numerator === undefined ? rate.num : rate.numerator;
      denominator = rate.denominator === undefined
          ? (rate.den === undefined ? 1 : rate.den)
          : rate.denominator;
    } else {
      throw new Error("retimedDateOverlay: rate must be a number, string, or rational object");
    }
    if (typeof numerator !== "number" || !isFinite(numerator)
        || Math.floor(numerator) !== numerator || numerator <= 0) {
      throw new Error("retimedDateOverlay: rate numerator must be a positive integer");
    }
    if (typeof denominator !== "number" || !isFinite(denominator)
        || Math.floor(denominator) !== denominator || denominator <= 0) {
      throw new Error("retimedDateOverlay: rate denominator must be a positive integer");
    }
  }
  return {numerator: numerator, denominator: denominator};
}

function normalizeSize(settings) {
  var size = settings.size;
  if (size !== undefined && size !== null) {
    var sizeWidth, sizeHeight;
    if (Array.isArray(size)) {
      sizeWidth = size[0];
      sizeHeight = size[1];
    } else if (typeof size === "object") {
      sizeWidth = size.width;
      sizeHeight = size.height;
    } else {
      throw new Error("retimedDateOverlay: size must be [width, height] or {width, height}");
    }
    return {
      width: normalizeDimension(sizeWidth, 1920, "width"),
      height: normalizeDimension(sizeHeight, 1080, "height")
    };
  }
  return {
    width: normalizeDimension(settings.width, 1920, "width"),
    height: normalizeDimension(settings.height, 1080, "height")
  };
}

function normalizeDimension(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !isFinite(value) || value <= 0) {
    throw new Error("retimedDateOverlay: " + name + " must be a positive finite number");
  }
  return value;
}

function normalizeStyle(style, width, height) {
  if (style === undefined || style === null) style = {};
  if (typeof style !== "object" || Array.isArray(style)) {
    throw new Error("retimedDateOverlay: style must be an object");
  }

  var fontSize = style.fontSize === undefined
          ? (style.size === undefined ? Math.round(height / 18) : style.size)
          : style.fontSize,
      defaultStrokeWidth = typeof fontSize === "number" ? Math.max(1, Math.round(fontSize / 20)) : 2,
      attributes = [],
      i, value, name;

  for (i = 0; i < ATTRIBUTE_NAMES.length; ++i) {
    name = ATTRIBUTE_NAMES[i][0];
    value = style[name] === undefined
        ? (name === "fill" && style.color !== undefined ? style.color
          : Object.prototype.hasOwnProperty.call(DEFAULT_STYLE, name) ? DEFAULT_STYLE[name]
          : undefined)
        : style[name];
    if (name === "fontSize" && value === undefined) value = fontSize;
    if (name === "strokeWidth" && value === undefined) value = defaultStrokeWidth;
    if (value === undefined || value === null) continue;
    if (typeof value === "number" && !isFinite(value)) {
      throw new Error("retimedDateOverlay: style." + name + " must be finite");
    }
    attributes.push([ATTRIBUTE_NAMES[i][1], String(value)]);
  }

  if (style.attributes !== undefined && style.attributes !== null) {
    if (typeof style.attributes !== "object" || Array.isArray(style.attributes)) {
      throw new Error("retimedDateOverlay: style.attributes must be an object");
    }
    for (var attribute in style.attributes) {
      if (!Object.prototype.hasOwnProperty.call(style.attributes, attribute)) continue;
      if (RESERVED_ATTRIBUTES[attribute]) {
        throw new Error("retimedDateOverlay: style.attributes." + attribute
            + " is reserved by the overlay frame");
      }
      value = style.attributes[attribute];
      if (value === undefined || value === null) continue;
      if (typeof value === "number" && !isFinite(value)) {
        throw new Error("retimedDateOverlay: style.attributes." + attribute + " must be finite");
      }
      attributes.push([attribute, String(value)]);
    }
  }

  return {
    attributes: attributes,
    position: normalizePosition(style, width, height),
    format: typeof style.format === "function" ? style.format : null,
    text: typeof style.text === "string" || typeof style.text === "function" ? style.text : null
  };
}

function normalizePosition(style, width, height) {
  var position = style.position,
      margin = style.margin === undefined ? Math.round(height / 16) : style.margin;

  if (typeof margin !== "number" || !isFinite(margin)) {
    throw new Error("retimedDateOverlay: style.margin must be finite");
  }

  if (position === undefined || position === null) {
    var x = style.x === undefined ? width / 2 : style.x,
        y = style.y === undefined ? height - margin : style.y;
    assertPosition(x, y, "style");
    return {kind: "constant", x: x, y: y};
  }

  if (typeof position === "function") {
    return {kind: "function", value: position};
  }

  if (Array.isArray(position)) {
    if (position.length === 0) {
      throw new Error("retimedDateOverlay: style.position keyframes are empty");
    }
    var times = new Array(position.length),
        xs = new Array(position.length),
        ys = new Array(position.length),
        i;
    for (i = 0; i < position.length; ++i) {
      var keyframe = position[i],
          time, keyX, keyY;
      if (Array.isArray(keyframe)) {
        time = keyframe[0];
        keyX = keyframe[1];
        keyY = keyframe[2];
      } else if (keyframe !== null && typeof keyframe === "object") {
        time = keyframe.time;
        keyX = keyframe.x;
        keyY = keyframe.y;
      } else {
        throw new Error("retimedDateOverlay: style.position keyframe " + i + " must be an object");
      }
      if (typeof time !== "number" || !isFinite(time)) {
        throw new Error("retimedDateOverlay: style.position keyframe " + i
            + " has a non-finite time");
      }
      if (i > 0 && time <= times[i - 1]) {
        throw new Error("retimedDateOverlay: style.position keyframe times must be"
            + " strictly increasing");
      }
      assertPosition(keyX, keyY, "style.position keyframe " + i);
      times[i] = time;
      xs[i] = keyX;
      ys[i] = keyY;
    }
    return {kind: "keys", times: times, xs: xs, ys: ys};
  }

  if (typeof position === "object") {
    assertPosition(position.x, position.y, "style.position");
    return {kind: "constant", x: position.x, y: position.y};
  }

  throw new Error("retimedDateOverlay: style.position must be an object, keyframe array,"
      + " or function");
}

function assertPosition(x, y, label) {
  if (typeof x !== "number" || !isFinite(x)) {
    throw new Error("retimedDateOverlay: " + label + " x must be finite");
  }
  if (typeof y !== "number" || !isFinite(y)) {
    throw new Error("retimedDateOverlay: " + label + " y must be finite");
  }
}

// Linear in material time, extrapolating from the nearest segment at the ends
// (like piecewise interpolation). Out-of-range material times stay continuous
// with the capture timeline instead of snapping.
function captureDateAt(capture, materialTime) {
  var times = capture.times,
      dates = capture.dates,
      n = times.length;
  if (n === 1) return dates[0];
  var lo = 0, hi = n - 1, mid;
  if (materialTime <= times[0]) {
    lo = 0;
    hi = 1;
  } else if (materialTime >= times[n - 1]) {
    lo = n - 2;
    hi = n - 1;
  } else {
    while (lo + 1 < hi) {
      mid = (lo + hi) >> 1;
      if (materialTime < times[mid]) hi = mid;
      else lo = mid;
    }
  }
  var u = (materialTime - times[lo]) / (times[hi] - times[lo]),
      value = Math.round(dates[lo] * (1 - u) + dates[hi] * u);
  if (!isFinite(value) || Math.abs(value) > MAX_DATE) {
    throw new RangeError("retimedDateOverlay: capture time " + value
        + " at material time " + materialTime + " is not a representable date");
  }
  return value;
}

function clipOpacityAt(opacity, progress, contextValue) {
  var value;
  if (opacity.kind === "constant") {
    value = opacity.value;
  } else if (opacity.kind === "function") {
    value = opacity.value(progress, contextValue);
    if (typeof value !== "number" || !isFinite(value)) {
      throw new Error("retimedDateOverlay: clip opacity function must return a finite number");
    }
  } else {
    var at = opacity.at, values = opacity.values, n = at.length;
    if (progress <= at[0]) value = values[0];
    else if (progress >= at[n - 1]) value = values[n - 1];
    else {
      var lo = 0, hi = n - 1, mid;
      while (lo + 1 < hi) {
        mid = (lo + hi) >> 1;
        if (progress < at[mid]) hi = mid;
        else lo = mid;
      }
      var u = (progress - at[lo]) / (at[lo + 1] - at[lo]);
      value = values[lo] * (1 - u) + values[lo + 1] * u;
    }
  }
  return clamp(value);
}

function positionAt(position, materialTime, contextValue) {
  var x, y;
  if (position.kind === "constant") {
    x = position.x;
    y = position.y;
  } else if (position.kind === "function") {
    var result = position.value(materialTime, contextValue);
    if (Array.isArray(result)) {
      x = result[0];
      y = result[1];
    } else if (result !== null && typeof result === "object") {
      x = result.x;
      y = result.y;
    } else {
      throw new Error("retimedDateOverlay: style.position function must return {x, y}");
    }
    if (typeof x !== "number" || !isFinite(x)
        || typeof y !== "number" || !isFinite(y)) {
      throw new Error("retimedDateOverlay: style.position function must return finite x and y");
    }
  } else {
    var times = position.times, xs = position.xs, ys = position.ys, n = times.length;
    var lo = 0, hi = n - 1, mid;
    if (n === 1) {
      x = xs[0];
      y = ys[0];
    } else {
      if (materialTime <= times[0]) {
        lo = 0;
        hi = 1;
      } else if (materialTime >= times[n - 1]) {
        lo = n - 2;
        hi = n - 1;
      } else {
        while (lo + 1 < hi) {
          mid = (lo + hi) >> 1;
          if (materialTime < times[mid]) hi = mid;
          else lo = mid;
        }
      }
      var u = (materialTime - times[lo]) / (times[hi] - times[lo]);
      x = xs[lo] * (1 - u) + xs[hi] * u;
      y = ys[lo] * (1 - u) + ys[hi] * u;
    }
  }
  return {x: x, y: y};
}

function textAt(style, captureTime, iso, contextValue) {
  if (style.format !== null) return String(style.format(new Date(captureTime), contextValue));
  if (typeof style.text === "function") {
    return String(style.text(new Date(captureTime), contextValue));
  }
  if (typeof style.text === "string") return style.text;
  return iso;
}

// A fresh read-only context is handed to every caller-supplied callback on
// every frame, so one callback cannot leak state into the next.
function context(frame, outputTime, materialTime, progress, captureTime, iso,
    clipIndex, clip, width, height) {
  return Object.freeze({
    frame: frame,
    outputTime: outputTime,
    materialTime: materialTime,
    progress: progress,
    clip: clipIndex,
    clipIndex: clipIndex,
    clipLabel: clip.label,
    captureTime: captureTime,
    date: new Date(captureTime),
    iso: iso,
    utc: iso,
    width: width,
    height: height
  });
}

function renderSvg(width, height, attributes, x, y, opacity, text) {
  var w = formatNumber(width),
      h = formatNumber(height),
      svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h
          + '" viewBox="0 0 ' + w + ' ' + h + '">',
      tag = '<text x="' + formatNumber(x) + '" y="' + formatNumber(y)
          + '" opacity="' + formatNumber(opacity) + '"';
  for (var i = 0; i < attributes.length; ++i) {
    tag += " " + attributes[i][0] + '="' + escapeAttribute(attributes[i][1]) + '"';
  }
  return svg + tag + ">" + escapeText(text) + "</text></svg>";
}

function formatNumber(value) {
  if (!isFinite(value)) return "0";
  var rounded = Math.round(value * 1e6) / 1e6;
  if (rounded === 0) return "0"; // normalizes -0
  return String(rounded);
}

function escapeText(value) {
  return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
}

function escapeAttribute(value) {
  return String(value)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/'/g, "&#39;");
}

// The smallest integer frame f such that f / rate >= time, computed exactly in
// integers when the time is rational. Clip boundaries therefore land on the
// same frame no matter how the output is split or how often it is sampled.
function frameAtOrAfter(time, numerator, denominator) {
  var frames = time * numerator / denominator,
      rounded = Math.round(frames),
      tolerance = Number.EPSILON * Math.max(1, Math.abs(frames)) * 8;
  // The tolerance only absorbs floating-point noise when time is already
  // frame-aligned; it never moves an ordinary boundary to another frame.
  if (Math.abs(frames - rounded) <= tolerance) return rounded;
  return Math.ceil(frames);
}
