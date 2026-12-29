import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../shared/errors.ts';
import { LOOKS_BY_ID } from '../../shared/presets.ts';
import type {
  CompileReport,
  GenerationIntent,
  ModelDescriptor,
  RequestPreview,
} from '../../shared/types.ts';
import type { InputMeta } from '../../server/adapters/types.ts';
import { compileGeneration } from '../../server/compiler/compile.ts';
import { composePrompt } from '../../server/compiler/prompts.ts';

const NOW = '2026-06-01T12:00:00.000Z';

function seedreamDescriptor(): ModelDescriptor {
  return {
    connectionId: 'con_snap',
    modelId: 'bytedance/seedream-4.5',
    displayName: 'Seedream 4.5',
    source: 'discovered',
    updatedAt: NOW,
    image: {
      generate: true,
      edit: { references: { min: 1, max: 4 } },
      maxN: 4,
      aspectRatios: ['16:9', '1:1'],
      resolutions: ['1K', '2K'],
      seed: true,
      negativePrompt: false,
      quality: ['standard', 'high'],
      outputFormats: ['png', 'jpeg'],
    },
    pricing: {
      image: {
        perImageUsd: 0.04,
        byResolutionUsd: { '1K': 0.03, '2K': 0.06 },
      },
    },
  };
}

function veoDescriptor(): ModelDescriptor {
  return {
    connectionId: 'con_snap',
    modelId: 'google/veo-3.1',
    displayName: 'Veo 3.1',
    source: 'discovered',
    updatedAt: NOW,
    video: {
      textToVideo: true,
      imageToVideo: true,
      referenceToVideo: true,
      frameInputs: ['first_frame', 'last_frame'],
      maxReferenceImages: 2,
      tasks: ['generate'],
      durationsSec: [4, 8],
      aspectRatios: ['16:9'],
      resolutions: ['720p', '1080p'],
      generateAudio: true,
      seed: true,
    },
    pricing: {
      video: {
        perSecond: [
          { resolutions: ['1080p'], audio: false, usdPerSecond: 0.5 },
          { resolutions: ['1080p'], audio: true, usdPerSecond: 0.8 },
        ],
      },
    },
  };
}

interface CapturedPreview {
  partial: Omit<CompileReport, 'request'>;
  metas: InputMeta[];
}

function stubPreview(): {
  requestPreview: (
    partial: Omit<CompileReport, 'request'>,
    metas: InputMeta[],
  ) => RequestPreview;
  captured: () => CapturedPreview;
} {
  let last: CapturedPreview | null = null;
  return {
    requestPreview(partial, metas) {
      last = { partial, metas };
      return {
        adapter: partial.target.adapter,
        method: 'POST',
        url: `https://stub.invalid/${partial.target.adapter}/${partial.kind}`,
        body: {
          model: partial.target.modelId,
          prompt: partial.finalPrompt,
          inputs: metas.map((meta) => meta.assetId),
        },
      };
    },
    captured() {
      assert.ok(last, 'requestPreview was not called');
      return last;
    },
  };
}

function compileError(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ApiError, `expected ApiError, got ${String(error)}`);
    return error;
  }
  assert.fail('expected an ApiError to be thrown');
}

function expectError(fn: () => unknown, status: number, code: string): ApiError {
  const error = compileError(fn);
  assert.equal(error.status, status, error.message);
  assert.equal(error.code, code, error.message);
  return error;
}

const CROSS_KIND = { mode: 'auto' as const };

function imageIntent(prompt = 'a red fox'): GenerationIntent {
  return {
    kind: 'image',
    prompt,
    output: {},
    target: CROSS_KIND,
  };
}

function videoIntent(prompt = 'waves at dusk'): GenerationIntent {
  return {
    kind: 'video',
    prompt,
    output: {},
    target: CROSS_KIND,
  };
}

test('compileGeneration snapshots an image report with look, controls, guided negative, and reference input', () => {
  const intent: GenerationIntent = {
    kind: 'image',
    prompt: '  Étude 写真 🎬\nsecond line  ',
    negativePrompt: '  blurry, extra fingers  ',
    inputs: [{ assetId: 'ast_ref1', role: 'reference' }],
    controls: {
      lookId: 'film-noir',
      lens: '35mm anamorphic prime',
      lighting: 'soft window light.',
      palette: '  teal and amber  ',
      filmStock: 'Kodak Portra 400',
    },
    output: {
      n: 2,
      aspectRatio: '16:9',
      resolution: '1K',
      seed: 0,
      quality: 'high',
      outputFormat: 'png',
    },
    target: { mode: 'pinned', connectionId: 'con_snap', modelId: 'bytedance/seedream-4.5' },
  };
  const inputEntries = [
    {
      assetId: 'ast_ref1',
      role: 'reference' as const,
      kind: 'image' as const,
      mime: 'image/png',
      ext: 'png',
    },
  ];
  const target: CompileReport['target'] = {
    mode: 'pinned',
    connectionId: 'con_snap',
    connectionName: 'OpenRouter',
    adapter: 'openrouter',
    modelId: 'bytedance/seedream-4.5',
    displayName: 'Seedream 4.5',
  };
  const intentBefore = structuredClone(intent);
  const entriesBefore = structuredClone(inputEntries);
  const targetBefore = structuredClone(target);
  const stub = stubPreview();

  const { report, normalized } = compileGeneration({
    intent,
    descriptor: seedreamDescriptor(),
    target,
    inputs: inputEntries,
    requestPreview: stub.requestPreview,
    local: false,
    nowIso: NOW,
  });

  const finalPrompt =
    'Étude 写真 🎬\nsecond line Style: Low-key film noir lighting with deep shadows, haze, and mystery. Lens: 35mm anamorphic prime. Lighting: soft window light. Color palette: teal and amber. Film stock: Kodak Portra 400. Avoid: blurry, extra fingers.';

  const expectedReport: CompileReport = {
    kind: 'image',
    target,
    prompt: 'Étude 写真 🎬\nsecond line',
    finalPrompt,
    negativePrompt: 'blurry, extra fingers',
    nativeParams: {
      n: 2,
      aspectRatio: '16:9',
      resolution: '1K',
      seed: 0,
      quality: 'high',
      outputFormat: 'png',
    },
    promptGuided: ['look', 'lens', 'lighting', 'palette', 'filmStock', 'negativePrompt'],
    inputs: [{ assetId: 'ast_ref1', role: 'reference', kind: 'image' }],
    estimate: { usd: 0.06, basis: 'estimate' },
    warnings: [
      'Style "Film Noir" is applied through prompt guidance for Seedream 4.5.',
      'Lens is applied through prompt guidance for Seedream 4.5.',
      'Lighting is applied through prompt guidance for Seedream 4.5.',
      'Color palette is applied through prompt guidance for Seedream 4.5.',
      'Film stock is applied through prompt guidance for Seedream 4.5.',
      'Negative prompt is appended as an Avoid clause because Seedream 4.5 has no native negative-prompt field.',
    ],
    request: {
      adapter: 'openrouter',
      method: 'POST',
      url: 'https://stub.invalid/openrouter/image',
      body: {
        model: 'bytedance/seedream-4.5',
        prompt: finalPrompt,
        inputs: ['ast_ref1'],
      },
    },
    compiledAt: NOW,
  };

  assert.deepEqual(report, expectedReport);
  assert.deepEqual(normalized, {
    kind: 'image',
    prompt: 'Étude 写真 🎬\nsecond line',
    negativePrompt: 'blurry, extra fingers',
    inputs: [{ assetId: 'ast_ref1', role: 'reference' }],
    controls: {
      lookId: 'film-noir',
      lens: '35mm anamorphic prime',
      lighting: 'soft window light.',
      palette: 'teal and amber',
      filmStock: 'Kodak Portra 400',
    },
    output: {
      n: 2,
      aspectRatio: '16:9',
      resolution: '1K',
      seed: 0,
      quality: 'high',
      outputFormat: 'png',
    },
    target: { mode: 'pinned', connectionId: 'con_snap', modelId: 'bytedance/seedream-4.5' },
  });

  const captured = stub.captured();
  const { request: _request, ...expectedPartial } = expectedReport;
  assert.deepEqual(captured.partial, expectedPartial);
  assert.equal('request' in captured.partial, false);
  assert.deepEqual(captured.metas, [
    { assetId: 'ast_ref1', role: 'reference', kind: 'image', mime: 'image/png', ext: 'png' },
  ]);

  // Inputs and target are never mutated.
  assert.deepEqual(intent, intentBefore);
  assert.deepEqual(inputEntries, entriesBefore);
  assert.deepEqual(target, targetBefore);
});

test('compileGeneration snapshots a video report with camera moves, lighting, palette, and first frame', () => {
  const intent: GenerationIntent = {
    kind: 'video',
    prompt: 'Waves crash at dusk 山田',
    inputs: [{ assetId: 'ast_frame', role: 'first_frame' }],
    controls: {
      cameraMoveIds: ['orbit-left', 'slow-push-in'],
      lighting: 'warm dusk glow',
      palette: 'amber and rose',
    },
    output: {
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSec: 8,
      generateAudio: false,
      seed: 42,
    },
    target: { mode: 'auto' },
  };
  const inputEntries = [
    {
      assetId: 'ast_frame',
      role: 'first_frame' as const,
      kind: 'image' as const,
      mime: 'image/png',
      ext: 'png',
    },
  ];
  // Pass a pinned target object; the report must mirror normalized.target.mode (auto).
  const target: CompileReport['target'] = {
    mode: 'pinned',
    connectionId: 'con_snap',
    connectionName: 'OpenRouter',
    adapter: 'openrouter',
    modelId: 'google/veo-3.1',
    displayName: 'Veo 3.1',
  };
  const stub = stubPreview();

  const { report, normalized } = compileGeneration({
    intent,
    descriptor: veoDescriptor(),
    target,
    inputs: inputEntries,
    requestPreview: stub.requestPreview,
    local: false,
    nowIso: NOW,
  });

  const finalPrompt =
    'Waves crash at dusk 山田 Camera: The camera orbits left around the subject. The camera pushes in slowly toward the subject. Lighting: warm dusk glow. Color palette: amber and rose.';

  assert.deepEqual(report, {
    kind: 'video',
    target: { ...target, mode: 'auto' },
    prompt: 'Waves crash at dusk 山田',
    finalPrompt,
    nativeParams: {
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSec: 8,
      generateAudio: false,
      seed: 42,
    },
    promptGuided: ['camera', 'lighting', 'palette'],
    inputs: [{ assetId: 'ast_frame', role: 'first_frame', kind: 'image' }],
    estimate: { usd: 4, basis: 'estimate' },
    warnings: [
      'Camera moves are applied through prompt guidance for Veo 3.1.',
      'Lighting is applied through prompt guidance for Veo 3.1.',
      'Color palette is applied through prompt guidance for Veo 3.1.',
    ],
    request: {
      adapter: 'openrouter',
      method: 'POST',
      url: 'https://stub.invalid/openrouter/video',
      body: {
        model: 'google/veo-3.1',
        prompt: finalPrompt,
        inputs: ['ast_frame'],
      },
    },
    compiledAt: NOW,
  });
  assert.equal(normalized.kind, 'video');
  assert.deepEqual(normalized.output, {
    aspectRatio: '16:9',
    resolution: '1080p',
    durationSec: 8,
    generateAudio: false,
    seed: 42,
  });
  assert.deepEqual(normalized.controls, {
    cameraMoveIds: ['orbit-left', 'slow-push-in'],
    lighting: 'warm dusk glow',
    palette: 'amber and rose',
  });
  assert.equal(normalized.target.mode, 'auto');
  assert.deepEqual(stub.captured().metas, [
    { assetId: 'ast_frame', role: 'first_frame', kind: 'image', mime: 'image/png', ext: 'png' },
  ]);
});

test('native negative prompt handling moves the negative prompt into nativeParams and drops the Avoid clause', () => {
  const descriptor = seedreamDescriptor();
  descriptor.image = { ...descriptor.image!, negativePrompt: true };
  const intent: GenerationIntent = {
    kind: 'image',
    prompt: 'A quiet field at first light',
    negativePrompt: 'blurry, low detail',
    output: {},
    target: { mode: 'pinned', connectionId: 'con_snap', modelId: 'bytedance/seedream-4.5' },
  };
  const stub = stubPreview();
  const { report } = compileGeneration({
    intent,
    descriptor,
    target: {
      mode: 'pinned',
      connectionId: 'con_snap',
      connectionName: 'OpenRouter',
      adapter: 'openrouter',
      modelId: 'bytedance/seedream-4.5',
      displayName: 'Seedream 4.5',
    },
    inputs: [],
    requestPreview: stub.requestPreview,
    local: false,
    nowIso: NOW,
  });

  assert.equal(report.finalPrompt, 'A quiet field at first light');
  assert.equal(report.negativePrompt, 'blurry, low detail');
  assert.deepEqual(report.nativeParams, { n: 1, negativePrompt: 'blurry, low detail' });
  assert.deepEqual(report.promptGuided, []);
  assert.deepEqual(report.warnings, []);
  assert.equal(report.finalPrompt.includes('Avoid:'), false);
});

test('video never uses a native negative prompt even if an image section declares one', () => {
  const base = veoDescriptor();
  const descriptor: ModelDescriptor = {
    ...base,
    image: { generate: true, negativePrompt: true },
    video: { ...base.video!, durationsSec: [4] },
    pricing: { video: { perSecond: [{ usdPerSecond: 0.1 }] } },
  };
  const stub = stubPreview();
  const { report } = compileGeneration({
    intent: {
      kind: 'video',
      prompt: 'A storm over the coast',
      negativePrompt: 'text watermark',
      output: { durationSec: 4 },
      target: { mode: 'auto' },
    },
    descriptor,
    target: {
      mode: 'auto',
      connectionId: 'con_snap',
      connectionName: 'OpenRouter',
      adapter: 'openrouter',
      modelId: 'google/veo-3.1',
      displayName: 'Veo 3.1',
    },
    inputs: [],
    requestPreview: stub.requestPreview,
    local: false,
    nowIso: NOW,
  });

  assert.equal(report.finalPrompt, 'A storm over the coast Avoid: text watermark.');
  assert.equal(report.negativePrompt, 'text watermark');
  assert.equal('negativePrompt' in report.nativeParams, false);
  assert.deepEqual(report.promptGuided, ['negativePrompt']);
  assert.deepEqual(report.warnings, [
    'Negative prompt is appended as an Avoid clause because Veo 3.1 has no native negative-prompt field.',
  ]);
  assert.deepEqual(report.estimate, { usd: 0.4, basis: 'estimate' });
});

test('prompt transcription preserves Unicode, CJK, emoji, and internal newlines exactly', () => {
  const prompt = '  Édge 写真 🎬\nemojis 👩‍🚀 & symbols <>&"\n\nline three  ';
  const expected = 'Édge 写真 🎬\nemojis 👩‍🚀 & symbols <>&"\n\nline three';
  const stub = stubPreview();
  const { report, normalized } = compileGeneration({
    intent: { kind: 'image', prompt, output: {}, target: { mode: 'auto' } },
    descriptor: seedreamDescriptor(),
    target: {
      mode: 'auto',
      connectionId: 'con_snap',
      connectionName: 'OpenRouter',
      adapter: 'openrouter',
      modelId: 'bytedance/seedream-4.5',
      displayName: 'Seedream 4.5',
    },
    inputs: [],
    requestPreview: stub.requestPreview,
    local: false,
    nowIso: NOW,
  });
  assert.equal(normalized.prompt, expected);
  assert.equal(report.prompt, expected);
  assert.equal(report.finalPrompt, expected);
});

test('compileGeneration rejects invalid prompts, controls, duplicate inputs, and capability gaps with typed codes', () => {
  const image = seedreamDescriptor();
  const target: CompileReport['target'] = {
    mode: 'pinned',
    connectionId: 'con_snap',
    connectionName: 'OpenRouter',
    adapter: 'openrouter',
    modelId: 'bytedance/seedream-4.5',
    displayName: 'Seedream 4.5',
  };
  const run = (
    intent: GenerationIntent,
    descriptor: ModelDescriptor = image,
    inputs: Array<{ assetId: string; role: 'reference' | 'first_frame' | 'last_frame'; kind: 'image'; mime?: string; ext?: string }> = [],
  ) =>
    compileGeneration({
      intent,
      descriptor,
      target: { ...target, displayName: descriptor.displayName, adapter: descriptor.video ? 'openrouter' : 'openrouter' },
      inputs,
      requestPreview: stubPreview().requestPreview,
      local: false,
      nowIso: NOW,
    });

  for (const prompt of ['', '   ', '\n\t ']) {
    expectError(() => run({ ...imageIntent(prompt) }), 400, 'invalid_request');
  }
  expectError(() => run(imageIntent('a'.repeat(8001))), 400, 'invalid_request');

  // Duplicate input assetIds.
  expectError(
    () =>
      run({
        kind: 'image',
        prompt: 'Two refs',
        inputs: [
          { assetId: 'ast_same', role: 'reference' },
          { assetId: 'ast_same', role: 'reference' },
        ],
        output: {},
        target: CROSS_KIND,
      }),
    400,
    'invalid_request',
  );

  // Control strings longer than 300 characters.
  for (const field of ['lens', 'lighting', 'palette', 'filmStock'] as const) {
    expectError(
      () => run({ ...imageIntent('Field'), controls: { [field]: 'x'.repeat(301) } }),
      400,
      'invalid_request',
    );
  }
  expectError(
    () => run({ ...imageIntent('Field'), controls: { lookId: 'x'.repeat(301) } }),
    400,
    'invalid_request',
  );
  expectError(
    () =>
      run(
        {
          ...videoIntent('Field'),
          controls: { cameraMoveIds: ['x'.repeat(301)] },
        },
        veoDescriptor(),
      ),
    400,
    'invalid_request',
  );
  expectError(
    () => run({ ...imageIntent('Field'), controls: { lens: 42 as unknown as string } }),
    400,
    'invalid_request',
  );

  // n > maxN.
  const tooMany = expectError(
    () => run({ ...imageIntent('Five'), output: { n: 5 } }),
    422,
    'unsupported_value',
  );
  assert.deepEqual(tooMany.details, { supported: 4 });

  // generate:false with no inputs.
  const editOnly: ModelDescriptor = {
    ...image,
    image: { ...image.image!, generate: false, edit: { references: { min: 1, max: 1 } } },
  };
  expectError(() => run(imageIntent('No source'), editOnly), 422, 'missing_capability');

  // Inputs must match the validated intent one-to-one by assetId, role, and order.
  const validInput = {
    assetId: 'ast_ref1',
    role: 'reference' as const,
    kind: 'image' as const,
    mime: 'image/png',
    ext: 'png',
  };
  expectError(
    () =>
      run(
        {
          kind: 'image',
          prompt: 'Missing entries',
          inputs: [{ assetId: 'ast_ref1', role: 'reference' }],
          output: {},
          target: CROSS_KIND,
        },
        image,
        [],
      ),
    400,
    'invalid_request',
  );
  expectError(
    () =>
      run(
        {
          kind: 'image',
          prompt: 'Unexpected entries',
          output: {},
          target: CROSS_KIND,
        },
        image,
        [validInput],
      ),
    400,
    'invalid_request',
  );
  expectError(
    () =>
      run(
        {
          kind: 'image',
          prompt: 'Wrong asset',
          inputs: [{ assetId: 'ast_ref1', role: 'reference' }],
          output: {},
          target: CROSS_KIND,
        },
        image,
        [{ ...validInput, assetId: 'ast_other' }],
      ),
    400,
    'invalid_request',
  );
  expectError(
    () =>
      run(
        {
          kind: 'image',
          prompt: 'Wrong role',
          inputs: [{ assetId: 'ast_ref1', role: 'reference' }],
          output: {},
          target: CROSS_KIND,
        },
        image,
        [{ ...validInput, role: 'first_frame' }],
      ),
    400,
    'invalid_request',
  );
  expectError(
    () =>
      run(
        {
          kind: 'image',
          prompt: 'Wrong order',
          inputs: [
            { assetId: 'ast_a', role: 'reference' },
            { assetId: 'ast_b', role: 'reference' },
          ],
          output: {},
          target: CROSS_KIND,
        },
        image,
        [validInput, { ...validInput, assetId: 'ast_b' }].map((entry) => ({
          ...entry,
          assetId: entry.assetId === 'ast_ref1' ? 'ast_b' : 'ast_a',
        })),
      ),
    400,
    'invalid_request',
  );
});

test('prompt composition validates look and camera ids and rejects camera moves on images', () => {
  const image = seedreamDescriptor();
  const video = veoDescriptor();
  const runImage = (controls: GenerationIntent['controls']) =>
    compileGeneration({
      intent: { kind: 'image', prompt: 'A field', controls, output: {}, target: CROSS_KIND },
      descriptor: image,
      target: {
        mode: 'auto',
        connectionId: 'con_snap',
        connectionName: 'OpenRouter',
        adapter: 'openrouter',
        modelId: image.modelId,
        displayName: image.displayName,
      },
      inputs: [],
      requestPreview: stubPreview().requestPreview,
      local: false,
      nowIso: NOW,
    });
  const runVideo = (controls: GenerationIntent['controls']) =>
    compileGeneration({
      intent: { kind: 'video', prompt: 'A storm', controls, output: {}, target: CROSS_KIND },
      descriptor: video,
      target: {
        mode: 'auto',
        connectionId: 'con_snap',
        connectionName: 'OpenRouter',
        adapter: 'openrouter',
        modelId: video.modelId,
        displayName: video.displayName,
      },
      inputs: [],
      requestPreview: stubPreview().requestPreview,
      local: false,
      nowIso: NOW,
    });

  expectError(() => runImage({ cameraMoveIds: ['orbit-left'] }), 422, 'unsupported_value');
  expectError(() => runImage({ lookId: 'not-a-real-look' }), 422, 'unsupported_value');
  expectError(() => runVideo({ cameraMoveIds: ['not-a-real-move'] }), 422, 'unsupported_value');
  const duplicate = expectError(
    () => runVideo({ cameraMoveIds: ['orbit-left', 'orbit-left'] }),
    400,
    'invalid_request',
  );
  assert.match(duplicate.message, /duplicate/i);

  const filmNoir = LOOKS_BY_ID['film-noir']!;
  const originalKinds = filmNoir.kinds;
  try {
    filmNoir.kinds = ['video'];
    expectError(() => runImage({ lookId: 'film-noir' }), 422, 'unsupported_value');
    filmNoir.kinds = ['image'];
    expectError(() => runVideo({ lookId: 'film-noir' }), 422, 'unsupported_value');
  } finally {
    filmNoir.kinds = originalKinds;
  }
});

test('blank controls are ignored and normalized out of the intent', () => {
  const image = seedreamDescriptor();
  const { report, normalized } = compileGeneration({
    intent: {
      kind: 'image',
      prompt: 'A field',
      controls: {
        lighting: '   ',
        lens: '  35mm.',
        palette: '',
        filmStock: '\t\n',
      },
      output: {},
      target: CROSS_KIND,
    },
    descriptor: image,
    target: {
      mode: 'auto',
      connectionId: 'con_snap',
      connectionName: 'OpenRouter',
      adapter: 'openrouter',
      modelId: image.modelId,
      displayName: image.displayName,
    },
    inputs: [],
    requestPreview: stubPreview().requestPreview,
    local: false,
    nowIso: NOW,
  });
  assert.deepEqual(normalized.controls, { lens: '35mm.' });
  assert.equal(report.finalPrompt, 'A field Lens: 35mm.');
  assert.deepEqual(report.promptGuided, ['lens']);
  assert.deepEqual(report.warnings, ['Lens is applied through prompt guidance for Seedream 4.5.']);
  assert.deepEqual(report.nativeParams, { n: 1 });
});

test('cost estimates mark local zero cost and append the unknown-cost warning last', () => {
  const priced = seedreamDescriptor();
  const localStub = stubPreview();
  const local = compileGeneration({
    intent: { ...imageIntent('Field'), output: { n: 2 } },
    descriptor: priced,
    target: {
      mode: 'auto',
      connectionId: 'con_snap',
      connectionName: 'Local',
      adapter: 'openai',
      modelId: priced.modelId,
      displayName: priced.displayName,
    },
    inputs: [],
    requestPreview: localStub.requestPreview,
    local: true,
    nowIso: NOW,
  });
  assert.deepEqual(local.report.estimate, { usd: 0, basis: 'local' });
  assert.deepEqual(local.report.warnings, []);
  assert.deepEqual(local.report.nativeParams, { n: 2 });

  const unpriced: ModelDescriptor = { ...priced, pricing: undefined };
  const { report } = compileGeneration({
    intent: {
      kind: 'image',
      prompt: 'Field',
      controls: { lookId: 'film-noir' },
      output: {},
      target: CROSS_KIND,
    },
    descriptor: unpriced,
    target: {
      mode: 'auto',
      connectionId: 'con_snap',
      connectionName: 'OpenRouter',
      adapter: 'openrouter',
      modelId: unpriced.modelId,
      displayName: unpriced.displayName,
    },
    inputs: [],
    requestPreview: stubPreview().requestPreview,
    local: false,
    nowIso: NOW,
  });
  assert.deepEqual(report.estimate, {
    usd: null,
    basis: 'unknown',
    note: 'No image pricing configured for this model.',
  });
  assert.deepEqual(report.warnings, [
    'Style "Film Noir" is applied through prompt guidance for Seedream 4.5.',
    'Cost estimate is unknown for this model.',
  ]);
});

test('composePrompt returns the composed fields, warnings, and guided order', () => {
  const result = composePrompt(
    {
      kind: 'video',
      prompt: '  A storm  ',
      negativePrompt: ' rain ',
      controls: {
        lookId: 'film-noir',
        cameraMoveIds: ['slow-push-in'],
        lens: '24mm',
        lighting: 'moody',
        palette: 'blue',
        filmStock: 'Kodak 500T',
      },
      output: {},
      target: CROSS_KIND,
    },
    { displayName: 'Veo 3.1' },
  );
  assert.equal(result.lookName, 'Film Noir');
  assert.equal(result.nativeNegativePrompt, null);
  assert.equal(result.guidedNegativePrompt, 'rain');
  assert.equal(
    result.finalPrompt,
    'A storm Style: Low-key film noir lighting with deep shadows, haze, and mystery. Camera: The camera pushes in slowly toward the subject. Lens: 24mm. Lighting: moody. Color palette: blue. Film stock: Kodak 500T. Avoid: rain.',
  );
  assert.deepEqual(result.promptGuided, [
    'look',
    'camera',
    'lens',
    'lighting',
    'palette',
    'filmStock',
    'negativePrompt',
  ]);
  assert.deepEqual(result.warnings, [
    'Style "Film Noir" is applied through prompt guidance for Veo 3.1.',
    'Camera moves are applied through prompt guidance for Veo 3.1.',
    'Lens is applied through prompt guidance for Veo 3.1.',
    'Lighting is applied through prompt guidance for Veo 3.1.',
    'Color palette is applied through prompt guidance for Veo 3.1.',
    'Film stock is applied through prompt guidance for Veo 3.1.',
    'Negative prompt is appended as an Avoid clause because Veo 3.1 has no native negative-prompt field.',
  ]);

  const native = composePrompt(
    {
      kind: 'image',
      prompt: 'A field',
      negativePrompt: 'blur',
      output: {},
      target: CROSS_KIND,
    },
    { displayName: 'Seedream 4.5', nativeNegativePrompt: true },
  );
  assert.deepEqual(native, {
    finalPrompt: 'A field',
    promptGuided: [],
    nativeNegativePrompt: 'blur',
    guidedNegativePrompt: null,
    warnings: [],
    lookName: null,
  });
});

test('character references mode adds the clause before Style and reports the injected inputs', () => {
  const STYLE = 'Style: Low-key film noir lighting with deep shadows, haze, and mystery.';
  const baseIntent: GenerationIntent = {
    kind: 'image',
    prompt: 'A portrait',
    characterId: 'char_mira',
    controls: { lookId: 'film-noir' },
    output: { n: 1 },
    target: { mode: 'auto' },
  };
  const target: CompileReport['target'] = {
    mode: 'auto',
    connectionId: 'con_snap',
    connectionName: 'Snapshot',
    adapter: 'openai',
    modelId: 'bytedance/seedream-4.5',
    displayName: 'Seedream 4.5',
  };
  const referencesCharacter = {
    id: 'char_mira',
    name: 'Mira',
    description: '29, tall, dark hair!',
    mode: 'references' as const,
    referenceCount: 1,
    totalReferences: 2,
    capacity: 2,
    promptReason: null,
  };

  const references = compileGeneration({
    intent: baseIntent,
    descriptor: seedreamDescriptor(),
    target,
    inputs: [{ assetId: 'a', role: 'reference', kind: 'image' }],
    character: referencesCharacter,
    characterInputs: [{ assetId: 'a', role: 'reference', kind: 'image' }],
    requestPreview: stubPreview().requestPreview,
    local: false,
    nowIso: NOW,
  });
  assert.equal(
    references.report.finalPrompt,
    `A portrait The subject matches the reference images of Mira: 29, tall, dark hair. ${STYLE}`,
  );
  assert.deepEqual(references.report.promptGuided, ['look']);
  assert.deepEqual(references.report.character, {
    id: 'char_mira',
    name: 'Mira',
    mode: 'references',
    referenceCount: 1,
  });
  assert.deepEqual(references.report.inputs, [{ assetId: 'a', role: 'reference', kind: 'image' }]);
  assert.deepEqual(references.normalized, {
    kind: 'image',
    prompt: 'A portrait',
    characterId: 'char_mira',
    controls: { lookId: 'film-noir' },
    output: { n: 1 },
    target: { mode: 'auto' },
  });
  assert.equal(references.normalized.inputs, undefined);
  assert.equal(
    references.report.warnings[0],
    'Character "Mira" has 2 reference image(s); Seedream 4.5 accepts 2 with the current inputs — using 1 of them.',
  );

  // Caller input first, then character inputs, no cap warning when all references fit.
  const both = compileGeneration({
    intent: { ...baseIntent, inputs: [{ assetId: 'caller', role: 'reference' }] },
    descriptor: seedreamDescriptor(),
    target,
    inputs: [
      { assetId: 'caller', role: 'reference', kind: 'image' },
      { assetId: 'a', role: 'reference', kind: 'image' },
    ],
    character: { ...referencesCharacter, referenceCount: 2, totalReferences: 2 },
    characterInputs: [{ assetId: 'a', role: 'reference', kind: 'image' }],
    requestPreview: stubPreview().requestPreview,
    local: false,
    nowIso: NOW,
  });
  assert.deepEqual(
    both.report.inputs.map((i) => i.assetId),
    ['caller', 'a'],
  );
  assert.equal(both.report.warnings.some((w) => w.startsWith('Character "Mira" has')), false);
  assert.equal(
    both.report.finalPrompt,
    `A portrait The subject matches the reference images of Mira: 29, tall, dark hair. ${STYLE}`,
  );
});

test('character prompt mode adds promptGuided first, warns with the reason, and keeps report referenceCount zero', () => {
  const STYLE = 'Style: Low-key film noir lighting with deep shadows, haze, and mystery.';
  const baseIntent: GenerationIntent = {
    kind: 'image',
    prompt: 'A portrait',
    characterId: 'char_mira',
    controls: { lookId: 'film-noir' },
    output: { n: 1 },
    target: { mode: 'auto' },
  };
  const target: CompileReport['target'] = {
    mode: 'auto',
    connectionId: 'con_snap',
    connectionName: 'Snapshot',
    adapter: 'openai',
    modelId: 'bytedance/seedream-4.5',
    displayName: 'Seedream 4.5',
  };
  const stub = stubPreview();
  const prompt = compileGeneration({
    intent: baseIntent,
    descriptor: seedreamDescriptor(),
    target,
    inputs: [],
    character: {
      id: 'char_mira',
      name: 'Mira',
      description: '29, tall, dark hair!',
      mode: 'prompt',
      referenceCount: 0,
      totalReferences: 0,
      capacity: 4,
      promptReason: 'the model does not support reference image inputs',
    },
    characterInputs: [],
    requestPreview: stub.requestPreview,
    local: false,
    nowIso: NOW,
  });
  assert.equal(
    prompt.report.finalPrompt,
    `A portrait Keep the subject consistent with the character Mira: 29, tall, dark hair. ${STYLE}`,
  );
  assert.deepEqual(prompt.report.promptGuided, ['character', 'look']);
  assert.deepEqual(prompt.report.character, {
    id: 'char_mira',
    name: 'Mira',
    mode: 'prompt',
    referenceCount: 0,
  });
  assert.equal(
    prompt.report.warnings[0],
    'Character "Mira" is applied through prompt guidance for Seedream 4.5: the model does not support reference image inputs.',
  );
  assert.equal(
    prompt.report.warnings[1],
    'Style "Film Noir" is applied through prompt guidance for Seedream 4.5.',
  );
  assert.deepEqual(stub.captured().metas, []);
});

test('compileGeneration without a character keeps the legacy report shape', () => {
  const plain = compileGeneration({
    intent: { kind: 'image', prompt: 'A portrait', output: { n: 1 }, target: { mode: 'auto' } },
    descriptor: seedreamDescriptor(),
    target: {
      mode: 'auto',
      connectionId: 'con_snap',
      connectionName: 'Snapshot',
      adapter: 'openai',
      modelId: 'bytedance/seedream-4.5',
      displayName: 'Seedream 4.5',
    },
    inputs: [],
    requestPreview: stubPreview().requestPreview,
    local: false,
    nowIso: NOW,
  });
  assert.equal('character' in plain.report, false);
  assert.equal('characterId' in plain.normalized, false);
});

test('character inputs are validated as effective intent inputs, not trusted', () => {
  const target: CompileReport['target'] = {
    mode: 'auto',
    connectionId: 'con_snap',
    connectionName: 'Snapshot',
    adapter: 'openai',
    modelId: 'bytedance/seedream-4.5',
    displayName: 'Seedream 4.5',
  };
  const character = {
    id: 'char_mira',
    name: 'Mira',
    description: '29, tall, dark hair!',
    mode: 'references' as const,
    referenceCount: 2,
    totalReferences: 2,
    capacity: 2,
    promptReason: null,
  };
  const run = (
    callerInputs: Array<{ assetId: string; role: 'reference' }>,
    characterInputs: Array<{ assetId: string; role: 'reference'; kind: 'image' }>,
  ) =>
    compileGeneration({
      intent: {
        kind: 'image',
        prompt: 'A portrait',
        ...(callerInputs.length > 0 ? { inputs: callerInputs } : {}),
        output: { n: 1 },
        target: { mode: 'auto' },
      },
      descriptor: seedreamDescriptor(),
      target,
      inputs: [...callerInputs, ...characterInputs].map((entry) => ({
        ...entry,
        kind: 'image' as const,
      })),
      character,
      characterInputs,
      requestPreview: stubPreview().requestPreview,
      local: false,
      nowIso: NOW,
    });

  // Duplicate assetId across caller and character inputs.
  const duplicate = compileError(() =>
    run([{ assetId: 'a', role: 'reference' }], [{ assetId: 'a', role: 'reference', kind: 'image' }]),
  );
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.code, 'invalid_request');

  // Exceeding the model's reference max.
  const overMax = compileError(() =>
    run(
      [
        { assetId: 'a', role: 'reference' },
        { assetId: 'b', role: 'reference' },
        { assetId: 'c', role: 'reference' },
        { assetId: 'd', role: 'reference' },
      ],
      [{ assetId: 'e', role: 'reference', kind: 'image' }],
    ),
  );
  assert.equal(overMax.status, 422);
  assert.equal(overMax.code, 'unsupported_value');
});
