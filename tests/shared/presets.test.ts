import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BUILT_IN_CAMERA_MOVES,
  BUILT_IN_LOOKS,
  CAMERA_MOVES_BY_ID,
  LOOKS_BY_ID,
} from '../../shared/presets.ts';

const REQUIRED_LOOKS = [
  'editorial-daylight',
  'golden-hour-skin',
  'flash-fashion',
  'monochrome-portrait',
  'film-noir',
  'pastel-editorial',
  'street-flash',
  'studio-beauty',
  'editorial-bw',
  'vintage-70s',
  'super8-memory',
  'desert-dusk',
  'nordic-minimal',
  'neon-night',
  'oil-paint',
  'watercolor-wash',
  'risograph-print',
  'claymation',
  'anime-cel',
  'graphic-novel',
  'product-studio',
  'product-lifestyle',
  'architectural-noon',
  'dream-bloom',
];

const REQUIRED_CAMERAS = [
  'static-lock',
  'slow-push-in',
  'pull-back',
  'dolly-left',
  'dolly-right',
  'orbit-left',
  'orbit-right',
  'crane-up',
  'crane-down',
  'handheld-follow',
  'tracking-side',
  'whip-pan',
  'crash-zoom',
  'aerial-rise',
  'drone-orbit',
  'bullet-time',
];

test('24 built-in looks and 16 camera moves', () => {
  assert.equal(BUILT_IN_LOOKS.length, 24);
  assert.equal(BUILT_IN_CAMERA_MOVES.length, 16);
});

test('look IDs are unique and required IDs are present', () => {
  const ids = BUILT_IN_LOOKS.map((look) => look.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of REQUIRED_LOOKS) {
    assert.ok(ids.includes(id), `Missing required look ID: ${id}`);
  }
});

test('camera move IDs are unique and required IDs are present', () => {
  const ids = BUILT_IN_CAMERA_MOVES.map((move) => move.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of REQUIRED_CAMERAS) {
    assert.ok(ids.includes(id), `Missing required camera ID: ${id}`);
  }
});

test('every look and camera prompt is at least 20 characters', () => {
  for (const look of BUILT_IN_LOOKS) {
    assert.ok(look.prompt.length >= 20, `Look ${look.id} prompt is too short`);
    assert.ok(look.name.trim().length > 0, `Look ${look.id} has no name`);
    assert.ok(look.category.trim().length > 0, `Look ${look.id} has no category`);
  }
  for (const move of BUILT_IN_CAMERA_MOVES) {
    assert.ok(move.prompt.length >= 20, `Camera move ${move.id} prompt is too short`);
    assert.ok(move.name.trim().length > 0, `Camera move ${move.id} has no name`);
  }
});

test('every look supports both image and video kinds', () => {
  for (const look of BUILT_IN_LOOKS) {
    assert.deepEqual([...look.kinds].sort(), ['image', 'video'], `Look ${look.id} kinds`);
  }
});

test('lookup maps cover every entry', () => {
  for (const look of BUILT_IN_LOOKS) {
    assert.equal(LOOKS_BY_ID[look.id], look);
  }
  for (const move of BUILT_IN_CAMERA_MOVES) {
    assert.equal(CAMERA_MOVES_BY_ID[move.id], move);
  }
});
