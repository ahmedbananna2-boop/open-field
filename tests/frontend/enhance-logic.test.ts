import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyEnhance,
  createInitialEnhanceState,
  defaultEnhanceTarget,
  enhanceReducer,
  type EnhanceModelOption,
  type EnhanceState,
} from '../../src/features/create/enhance-logic.ts';
import type { Target } from '../../shared/types.ts';

function pinned(connectionId: string, modelId: string): Target {
  return { mode: 'pinned', connectionId, modelId };
}

function option(overrides: Partial<EnhanceModelOption>): EnhanceModelOption {
  return {
    target: pinned('conn', 'model'),
    chat: true,
    favorite: false,
    ...overrides,
  };
}

test('createInitialEnhanceState starts closed, idle, and empty', () => {
  assert.deepEqual(createInitialEnhanceState(), {
    open: false,
    model: null,
    status: 'idle',
    result: '',
    truncated: false,
    error: null,
  });
  // A fresh object every time so reducers cannot share mutable state.
  assert.notEqual(createInitialEnhanceState(), createInitialEnhanceState());
});

test('defaultEnhanceTarget prefers the current chat model, then a favorite chat model, then the first chat model', () => {
  const options: EnhanceModelOption[] = [
    option({ target: pinned('c', 'image'), chat: false, favorite: true }),
    option({ target: pinned('c', 'plain') }),
    option({ target: pinned('c', 'fav'), favorite: true }),
    option({ target: { mode: 'auto' }, chat: true, favorite: true }),
  ];

  // Current is chat-capable: keep it even when it is not the favorite.
  assert.deepEqual(defaultEnhanceTarget(options, pinned('c', 'plain')), pinned('c', 'plain'));

  // Current is non-chat, auto, or missing: prefer the first favorite chat model.
  assert.deepEqual(defaultEnhanceTarget(options, pinned('c', 'image')), pinned('c', 'fav'));
  assert.deepEqual(defaultEnhanceTarget(options, { mode: 'auto' }), pinned('c', 'fav'));
  assert.deepEqual(defaultEnhanceTarget(options, null), pinned('c', 'fav'));

  // No favorites: first chat option, never auto and never a non-chat model.
  const noFavorites = options.filter((item) => !item.favorite);
  assert.deepEqual(defaultEnhanceTarget(noFavorites, pinned('c', 'image')), pinned('c', 'plain'));
  assert.deepEqual(defaultEnhanceTarget(noFavorites, { mode: 'auto' }), pinned('c', 'plain'));

  // Only non-chat or auto options: nothing selectable.
  const unusable: EnhanceModelOption[] = [
    option({ target: pinned('c', 'image'), chat: false, favorite: true }),
    option({ target: { mode: 'auto' }, chat: true, favorite: true }),
  ];
  assert.equal(defaultEnhanceTarget(unusable, null), null);
  assert.equal(defaultEnhanceTarget([], pinned('c', 'plain')), null);

  // Returned target is a copy, not the option's object reference.
  const chosen = defaultEnhanceTarget(options, null);
  assert.notEqual(chosen, options[2]!.target);
});

test('open selects a default chat model without requesting and never auto-routes', () => {
  const options: EnhanceModelOption[] = [
    option({ target: pinned('demo', 'demo-chat'), favorite: true }),
    option({ target: pinned('demo', 'demo-image'), chat: false, favorite: true }),
  ];
  let state = createInitialEnhanceState();
  state = enhanceReducer(state, { type: 'open', models: options });
  assert.equal(state.open, true);
  assert.equal(state.status, 'idle');
  assert.equal(state.result, '');
  assert.equal(state.error, null);
  assert.deepEqual(state.model, pinned('demo', 'demo-chat'));

  // Opening with model auto currently stored must still resolve to a pinned chat model.
  const autoState: EnhanceState = { ...state, model: { mode: 'auto' } };
  const reopened = enhanceReducer(autoState, { type: 'open', models: options });
  assert.deepEqual(reopened.model, pinned('demo', 'demo-chat'));

  // Opening with no chat models leaves model null and stays idle.
  const none = enhanceReducer(createInitialEnhanceState(), {
    type: 'open',
    models: [option({ target: pinned('demo', 'demo-image'), chat: false, favorite: true })],
  });
  assert.equal(none.model, null);
  assert.equal(none.status, 'idle');

  // Closing and resetting never mark loading.
  const closed = enhanceReducer(state, { type: 'close' });
  assert.equal(closed.open, false);
  assert.equal(closed.status, 'idle');
  const reset = enhanceReducer(state, { type: 'reset' });
  assert.deepEqual(reset, createInitialEnhanceState());
});

test('chooseModel requires a pinned target and opens idle; only start enters loading with a model', () => {
  let state = enhanceReducer(createInitialEnhanceState(), {
    type: 'open',
    models: [option({ target: pinned('c', 'chat-a') })],
  });
  assert.equal(state.status, 'idle');

  // Choosing auto is ignored.
  state = enhanceReducer(state, { type: 'chooseModel', target: { mode: 'auto' } });
  assert.deepEqual(state.model, pinned('c', 'chat-a'));

  state = enhanceReducer(state, { type: 'chooseModel', target: pinned('c', 'chat-b') });
  assert.deepEqual(state.model, pinned('c', 'chat-b'));
  assert.equal(state.status, 'idle');

  // Editing/other actions never set loading.
  state = enhanceReducer(state, { type: 'editResult', text: 'typed' });
  assert.equal(state.status, 'idle');
  state = enhanceReducer(state, { type: 'failure', message: 'boom' });
  assert.equal(state.status, 'error');
  assert.notEqual(state.status, 'loading');

  // Start without a model is a no-op.
  const noModel = enhanceReducer(createInitialEnhanceState(), { type: 'start' });
  assert.equal(noModel.status, 'idle');
  const autoModel = enhanceReducer(
    { ...state, model: { mode: 'auto' }, status: 'idle' },
    { type: 'start' },
  );
  assert.equal(autoModel.status, 'idle');

  // Start with a pinned model enters loading and clears prior error.
  const loading = enhanceReducer(state, { type: 'start' });
  assert.equal(loading.status, 'loading');
  assert.equal(loading.error, null);
  assert.deepEqual(loading.model, pinned('c', 'chat-b'));
});

test('success stores an editable result and edits stay local until explicitly applied', () => {
  const originalPrompt = 'A quiet field at dawn.';
  let state = enhanceReducer(createInitialEnhanceState(), {
    type: 'open',
    models: [option({ target: pinned('demo', 'demo-chat') })],
  });
  state = enhanceReducer(state, { type: 'start' });
  state = enhanceReducer(state, {
    type: 'success',
    prompt: '  A quiet field at dawn — photographed on 35mm film.  ',
    truncated: false,
  });
  assert.equal(state.status, 'ready');
  assert.equal(state.result, '  A quiet field at dawn — photographed on 35mm film.  ');
  assert.equal(state.truncated, false);
  assert.equal(state.error, null);

  // The main prompt outside the reducer is untouched; apply returns the edited value only when asked.
  assert.equal(originalPrompt, 'A quiet field at dawn.');
  assert.equal(applyEnhance(state), 'A quiet field at dawn — photographed on 35mm film.');

  state = enhanceReducer(state, { type: 'editResult', text: '  My edited prompt  ' });
  assert.equal(state.result, '  My edited prompt  ');
  // Applying does not mutate state.
  const before = JSON.stringify(state);
  assert.equal(applyEnhance(state), 'My edited prompt');
  assert.equal(JSON.stringify(state), before);

  // Whitespace-only edits cannot be applied.
  const empty = enhanceReducer(state, { type: 'editResult', text: '   ' });
  assert.equal(applyEnhance(empty), null);

  // Not-ready states never apply.
  assert.equal(applyEnhance(createInitialEnhanceState()), null);
  assert.equal(applyEnhance({ ...state, status: 'loading' }), null);
  assert.equal(applyEnhance({ ...state, status: 'error' }), null);
});

test('failure keeps the panel and chosen model, records the message, and leaves no applicable result', () => {
  let state = enhanceReducer(createInitialEnhanceState(), {
    type: 'open',
    models: [option({ target: pinned('demo', 'demo-chat') })],
  });
  state = enhanceReducer(state, { type: 'chooseModel', target: pinned('demo', 'other-chat') });
  state = enhanceReducer(state, { type: 'start' });
  state = enhanceReducer(state, { type: 'failure', message: 'Provider unavailable.' });
  assert.equal(state.open, true);
  assert.equal(state.status, 'error');
  assert.equal(state.error, 'Provider unavailable.');
  assert.deepEqual(state.model, pinned('demo', 'other-chat'));
  assert.equal(state.result, '');
  assert.equal(applyEnhance(state), null);

  // Retrying clears the error and enters loading again.
  state = enhanceReducer(state, { type: 'start' });
  assert.equal(state.status, 'loading');
  assert.equal(state.error, null);
});

test('truncated flag passes through success and resets on open/start/choose/reset', () => {
  let state = enhanceReducer(createInitialEnhanceState(), {
    type: 'open',
    models: [option({ target: pinned('demo', 'demo-chat') })],
  });
  state = enhanceReducer(state, { type: 'start' });
  state = enhanceReducer(state, {
    type: 'success',
    prompt: 'Long enhanced prompt',
    truncated: true,
  });
  assert.equal(state.truncated, true);
  assert.equal(state.result, 'Long enhanced prompt');

  // omitted flag defaults to false
  const notTruncated = enhanceReducer(
    enhanceReducer(state, { type: 'start' }),
    { type: 'success', prompt: 'Next' },
  );
  assert.equal(notTruncated.truncated, false);

  // reopening resets the flag and result
  const reopened = enhanceReducer(state, {
    type: 'open',
    models: [option({ target: pinned('demo', 'demo-chat') })],
  });
  assert.equal(reopened.truncated, false);
  assert.equal(reopened.result, '');
  assert.equal(reopened.status, 'idle');

  // choosing another model resets a ready result so a stale result is not attributed to it
  const chosen = enhanceReducer(state, { type: 'chooseModel', target: pinned('demo', 'new-chat') });
  assert.equal(chosen.status, 'idle');
  assert.equal(chosen.result, '');
  assert.equal(chosen.truncated, false);

  const reset = enhanceReducer(state, { type: 'reset' });
  assert.equal(reset.truncated, false);
  assert.equal(reset.result, '');
});
