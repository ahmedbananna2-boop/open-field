import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEMO_WARNING, createDemoAdapter } from '../../server/adapters/demo.ts';
import type { GenerationView } from '../../shared/types.ts';
import { bootTestApp, openSse } from '../helpers/boot.ts';
import { waitFor } from '../helpers/wait.ts';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test('demo flow: connect, sync, preview, generate image and video, list active jobs, and serve assets', async () => {
  const ctx = await bootTestApp({
    registry: {
      demo: createDemoAdapter({ delayMs: { image: 20, video: 120 } }),
    },
  });
  const sse = await openSse(ctx.baseUrl);
  try {
    // Empty app starts with no generations.
    const emptyList = await ctx.request('GET', '/api/generations?active=1');
    assert.equal(emptyList.status, 200, emptyList.text);
    assert.deepEqual(emptyList.json, { generations: [], total: 0, nextOffset: null });

    const createdConnection = await ctx.request('POST', '/api/connections', {
      adapter: 'demo',
      name: 'Demo Studio',
    });
    assert.equal(createdConnection.status, 201, createdConnection.text);
    const connection = createdConnection.json.connection;
    assert.equal(connection.baseUrl, 'demo://local');
    assert.equal(connection.hasKey, false);
    assert.equal(connection.concurrency, 1);
    assert.equal(createdConnection.text.includes('apiKey'), false);

    const synced = await ctx.request('POST', `/api/connections/${connection.id}/sync`);
    assert.equal(synced.status, 200, synced.text);
    assert.equal(synced.json.models.length, 3);
    assert.deepEqual(
      synced.json.models.map((model: { modelId: string }) => model.modelId),
      ['demo-image', 'demo-video', 'demo-chat'],
    );

    const imageIntent = {
      kind: 'image',
      prompt: 'A quiet golden field',
      output: { n: 2, aspectRatio: '16:9', resolution: '1K' },
      target: { mode: 'pinned', connectionId: connection.id, modelId: 'demo-image' },
    };
    const preview = await ctx.request('POST', '/api/compile/preview', { intent: imageIntent });
    assert.equal(preview.status, 200, preview.text);
    assert.equal(preview.json.report.target.adapter, 'demo');
    assert.equal(preview.json.report.target.modelId, 'demo-image');
    assert.equal(preview.json.report.request.url, 'demo://local/images');
    assert.equal(preview.json.report.estimate.basis, 'local');
    assert.equal(preview.json.intent.prompt, 'A quiet golden field');

    const afterPreview = await ctx.request('GET', '/api/generations');
    assert.equal(afterPreview.status, 200, afterPreview.text);
    assert.equal(afterPreview.json.total, 0);

    const imageSubmit = await ctx.request('POST', '/api/generations', { intent: imageIntent });
    assert.equal(imageSubmit.status, 201, imageSubmit.text);
    const imageId = imageSubmit.json.generation.id as string;
    assert.equal(imageSubmit.json.generation.status, 'queued');
    const imageEvent = await sse.waitFor(
      (event) => event.type === 'generation.updated' && event.generationId === imageId,
    );
    assert.equal(imageEvent.type, 'generation.updated');

    const imageDone = await waitFor(
      async () => {
        const res = await ctx.request('GET', `/api/generations/${imageId}`);
        const generation = res.json.generation as GenerationView;
        return generation.status === 'completed' ? generation : null;
      },
      { label: 'demo image completion', timeoutMs: 4000 },
    );
    assert.equal(imageDone.error, null);
    assert.equal(imageDone.costActualUsd, 0);
    assert.equal(imageDone.warnings.includes(DEMO_WARNING), true);
    assert.equal(imageDone.outputAssetIds.length, 2);
    assert.equal(imageDone.assets.length, 2);
    assert.equal(imageDone.compiled.finalPrompt, 'A quiet golden field');
    for (const assetId of imageDone.outputAssetIds) {
      assert.ok(
        await sse.waitFor(
          (event) => event.type === 'asset.created' && event.assetId === assetId,
        ),
      );
    }

    const assetsList = await ctx.request('GET', '/api/assets?source=generated');
    assert.equal(assetsList.status, 200, assetsList.text);
    assert.equal(assetsList.json.total, 2);
    assert.deepEqual(
      assetsList.json.assets.map((asset: { id: string }) => asset.id).sort(),
      [...imageDone.outputAssetIds].sort(),
    );
    const firstAsset = assetsList.json.assets.find(
      (asset: { id: string }) => asset.id === imageDone.outputAssetIds[0],
    );
    assert.ok(firstAsset);
    assert.equal(firstAsset.kind, 'image');
    assert.equal(firstAsset.mime, 'image/png');
    assert.equal(firstAsset.generation.id, imageId);
    assert.equal(firstAsset.generation.prompt, 'A quiet golden field');
    assert.equal(firstAsset.generation.compiledPrompt, 'A quiet golden field');

    const fileRes = await fetch(`${ctx.baseUrl}/api/assets/${firstAsset.id}/file`);
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get('content-type'), 'image/png');
    const imageBytes = new Uint8Array(await fileRes.arrayBuffer());
    assert.ok(imageBytes.byteLength > 100);
    assert.deepEqual([...imageBytes.subarray(0, 8)], PNG_MAGIC);

    const videoIntent = {
      kind: 'video',
      prompt: 'Slow camera move across the field',
      inputs: [{ assetId: firstAsset.id, role: 'first_frame' }],
      output: { durationSec: 4, aspectRatio: '16:9', resolution: '1K' },
      target: { mode: 'pinned', connectionId: connection.id, modelId: 'demo-video' },
    };
    const videoPreview = await ctx.request('POST', '/api/compile/preview', { intent: videoIntent });
    assert.equal(videoPreview.status, 200, videoPreview.text);
    assert.equal(videoPreview.json.report.inputs[0].assetId, firstAsset.id);
    assert.equal(videoPreview.json.report.inputs[0].role, 'first_frame');

    const videoSubmit = await ctx.request('POST', '/api/generations', { intent: videoIntent });
    assert.equal(videoSubmit.status, 201, videoSubmit.text);
    const videoId = videoSubmit.json.generation.id as string;
    const activeDuringVideo = await ctx.request('GET', '/api/generations?active=1');
    assert.equal(activeDuringVideo.status, 200, activeDuringVideo.text);
    assert.ok(activeDuringVideo.json.generations.length >= 1);
    for (const active of activeDuringVideo.json.generations as GenerationView[]) {
      assert.ok(active.status === 'queued' || active.status === 'running');
    }
    assert.ok(
      (activeDuringVideo.json.generations as GenerationView[]).some(
        (generation) => generation.id === videoId,
      ),
    );

    await sse.waitFor(
      (event) => event.type === 'generation.updated' && event.generationId === videoId,
    );
    const videoDone = await waitFor(
      async () => {
        const res = await ctx.request('GET', `/api/generations/${videoId}`);
        const generation = res.json.generation as GenerationView;
        return generation.status === 'completed' ? generation : null;
      },
      { label: 'demo video completion', timeoutMs: 4000 },
    );
    assert.equal(videoDone.error, null);
    assert.equal(videoDone.costActualUsd, 0);
    assert.equal(videoDone.warnings.includes(DEMO_WARNING), true);
    assert.equal(videoDone.outputAssetIds.length, 1);
    assert.equal(videoDone.assets.length, 1);
    const videoAsset = videoDone.assets[0]!;
    assert.equal(videoAsset.kind, 'video');
    assert.ok(videoAsset.mime.startsWith('video/'));

    const videoFile = await fetch(`${ctx.baseUrl}/api/assets/${videoAsset.id}/file`);
    assert.equal(videoFile.status, 200);
    assert.ok((videoFile.headers.get('content-type') ?? '').startsWith('video/'));
    const videoBytes = new Uint8Array(await videoFile.arrayBuffer());
    assert.ok(videoBytes.byteLength > 1000);

    const activeAfter = await ctx.request('GET', '/api/generations?active=1');
    assert.equal(activeAfter.status, 200, activeAfter.text);
    assert.deepEqual(activeAfter.json, { generations: [], total: 0, nextOffset: null });

    const mutualExclusion = await ctx.request('GET', '/api/generations?active=1&status=failed');
    assert.equal(mutualExclusion.status, 400);
    assert.equal(mutualExclusion.json.error.code, 'invalid_request');

    const unknown = await ctx.request('GET', '/api/nope');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error.code, 'not_found');
  } finally {
    sse.close();
    await ctx.close();
  }
});
