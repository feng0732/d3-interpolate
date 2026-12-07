# d3-interpolate

<a href="https://d3js.org"><img src="https://github.com/d3/d3/raw/main/docs/public/logo.svg" width="256" height="256"></a>

This module provides a variety of interpolation methods for blending between two values. Values may be numbers, colors, strings, arrays, or even deeply-nested objects.

## Retimed date overlays

`retimedDateOverlay(description)` builds a deterministic track that maps an
output frame number to a subtitle frame for an edited time-lapse. The caller
supplies unequally spaced capture-date keyframes in material time and a list of
clips that map a material interval to an output interval:

```js
const track = retimedDateOverlay({
  capture: [[0, new Date(Date.UTC(2026, 0, 1))], [30, new Date(Date.UTC(2026, 0, 1, 1))]],
  clips: [
    {material: [0, 10], output: [0, 5], opacity: [[0, 0], [1, 1]]},  // fast
    {material: [20, 10], output: [5, 10], opacity: [[0, 1], [1, 0]]}, // reversed
    {material: [28, 28], output: [10, 14]}                             // frozen
  ],
  rate: {numerator: 24000, denominator: 1001},
  size: {width: 1280, height: 720},
  style: {fontSize: 32, position: [[0, 94, 664], [30, 1186, 664]]}
});

track(96);        // {date, captureTime, materialTime, progress, opacity, svg, ...}
track.frames(96, 10); // identical subtitle frames to a segmented export
```

Capture dates and subtitle positions are sampled in material time, so reversing
or freezing a clip preserves their meaning. Opacity is sampled in the clip’s
own played progress (first delivered frame 0, last delivered frame 1), so fades
continue forward along the finished edit. `opacity` accepts a constant, a
progress function, an `[[progress, value], …]` keyframe array, or the
`fadeIn`/`fadeOut` durations in output seconds.

Every output frame belongs to exactly one clip (clip ranges are half-open in
output frames, split at the first frame whose time reaches the cut), so a
frame-by-frame export and a segmented export (`track.frames(start, count)`,
`track.frames({start, end})` or `track.range(start, end)`) produce exactly the
same result. Queries are pure and state-free: sampling out of order,
resampling, or mutating the description after construction cannot change an
already established answer. Unrepresentable capture dates, overlapping or
gapped clip arrangements, and invalid frame rates are rejected when the track
is built.

`track(frame)` returns `{frame, outputTime, clipIndex, materialTime, progress,
opacity, captureTime, date, iso, utc, text, x, y, svg, …}`; the SVG is a
transparent-background `1280×720`-style document containing a single `<text>`
element.

## Resources

- [Documentation](https://d3js.org/d3-interpolate)
- [Examples](https://observablehq.com/@d3/-/collection/d3-interpolate)
- [Releases](https://github.com/d3/d3-interpolate/releases)
- [Getting help](https://d3js.org/community)
