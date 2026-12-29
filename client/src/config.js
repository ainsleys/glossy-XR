// Constants shared by the page's modules (main.js, capture.js, playback.js). Moved out of main.js.
// This file imports nothing, so any module may read these while it loads.

// ---- config ----------------------------------------------------------------

const LAYERS = ['default', 'draft', 'review', 'final'];   // the values of a note's `stage` that the menu offers; the menu still says "Layer"
const MARKER_RADIUS = 0.06;
const PLAY_DISTANCE = 1.2;                        // metres; within this a marker is "near": previewed and lit, played on click (or on approach with autoplay on)
const NEAR_VIEW_DEG = 60;                         // a marker within PLAY_DISTANCE is "near" only within this angle of the head's forward direction
const NEAR_KEEP_DEG = 70;                         // the near marker stays near out to this angle
const BLOOM_MS = 450;             // the commit cue: a saved marker swells and glows for this long
const FRESH_MS = 5000;            // for this long a note the wearer just saved is drawn larger and bright, and the aim mark keeps off it
const FRESH_SIZE = 2.5;           // how much larger
const SILENT_PEAK = 0.02;        // below this a wrist-microphone clip holds no voice at all and is not kept; between the two it is kept with the warning
const QUIET_PEAK = 0.05;          // recording peak (RMS × 4) below which a clip is reported as near-silent
const DELETE_ARM_MS = 2500;                       // erase asks twice; the second press must come within this window
// A crowded room stays readable: only the nearest MAX_FULL markers within
// FULL_DISTANCE draw at full size; the rest are abstracted to small faint
// dots until approached. Nothing is hidden by this rule.
const MAX_FULL = 40;
const OLD_AFTER_DAYS = 180;                       // clips older than this are drawn a little dimmer
const DEFAULT_TRANSFORM = { scale: 1, rotX: 0, rotY: 0, rotZ: 0, x: 0, y: 0, z: 0, pointSize: 0.01 };

export { LAYERS, MARKER_RADIUS, PLAY_DISTANCE, NEAR_VIEW_DEG, NEAR_KEEP_DEG, BLOOM_MS, FRESH_MS, FRESH_SIZE, SILENT_PEAK, QUIET_PEAK, DELETE_ARM_MS, MAX_FULL, OLD_AFTER_DAYS, DEFAULT_TRANSFORM };
