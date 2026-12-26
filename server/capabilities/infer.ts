import type { ModelDescriptor } from '../../shared/types.ts';

const IMAGE_RE =
  /(flux|sdxl|stable[-_ ]?diffusion|sd[-_]?3|sd-cpp|qwen[-_ ]?image|z[-_ ]?image|seedream|dall[-_ ]?e|gpt-image|kolors|hidream)/i;
const TTS_RE = /(tts|kokoro|piper|speech|orpheus|bark|vibevoice)/i;
const UNSUPPORTED_RE = /(embed|rerank|whisper)/i;
const VISION_RE =
  /(llava|qwen.*vl|gemma-?3|llama.*vision|vision|pixtral|internvl|minicpm-v|moondream)/i;
const TOOL_RE =
  /(qwen|llama-?3|llama-?4|mistral|mixtral|deepseek|hermes|functionary|command-r|granite|tool)/i;

/**
 * Infer capabilities for a model exposed by an OpenAI-compatible server from
 * its model ID. Returns null for models Open Field cannot use (embeddings,
 * rerankers, speech-to-text).
 */
export function inferOpenAiModel(connectionId: string, modelId: string): ModelDescriptor | null {
  if (UNSUPPORTED_RE.test(modelId)) {
    return null;
  }

  const base = {
    connectionId,
    modelId,
    displayName: modelId,
    source: 'inferred' as const,
    updatedAt: new Date().toISOString(),
  };

  if (IMAGE_RE.test(modelId)) {
    const seed = !/gpt-image|dall-e/i.test(modelId);
    return {
      ...base,
      image: {
        generate: true,
        edit: { references: { min: 1, max: 1 } },
        maxN: 4,
        aspectRatios: ['1:1', '3:2', '2:3'],
        resolutions: ['1K'],
        seed,
      },
    };
  }

  if (TTS_RE.test(modelId)) {
    return {
      ...base,
      audio: {
        speech: { formats: ['mp3', 'wav'] },
      },
    };
  }

  const toolFamily = TOOL_RE.test(modelId);
  if (VISION_RE.test(modelId)) {
    return {
      ...base,
      chat: { vision: true, tools: toolFamily },
    };
  }

  return {
    ...base,
    chat: { tools: toolFamily },
  };
}
