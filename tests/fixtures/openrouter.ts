/**
 * Sample OpenRouter API responses for tests.
 * Shapes follow the Dec 2026 OpenRouter discovery endpoints.
 */

export const openrouterChatModel = {
  id: 'anthropic/claude-3.5-sonnet',
  name: 'Claude 3.5 Sonnet',
  architecture: {
    output_modalities: ['text'],
    input_modalities: ['text', 'image'],
    supported_parameters: ['tools'],
  },
  pricing: {
    prompt: '0.000003',
    completion: '0.000015',
  },
};

/** Minimal image entry as also returned by /models (merged with the richer /images/models entry). */
export const openrouterSeedreamSummary = {
  id: 'bytedance-seed/seedream-4.5',
  name: 'Seedream 4.5',
  architecture: {
    output_modalities: ['image'],
    input_modalities: ['text', 'image'],
  },
};

export const openrouterSeedreamEndpointsPath =
  '/api/v1/images/models/bytedance-seed%2Fseedream-4.5/endpoints';

export const openrouterSeedreamModel = {
  id: 'bytedance-seed/seedream-4.5',
  name: 'Seedream 4.5',
  architecture: {
    output_modalities: ['image'],
    input_modalities: ['text', 'image'],
  },
  supported_parameters: {
    n: { min: 1, max: 4 },
    aspect_ratio: { type: 'enum', enum: ['16:9', '9:16', '1:1', '21:9', '4:3'] },
    resolution: { type: 'enum', enum: ['1K', '2K', '4K'] },
    quality: { type: 'enum', enum: ['standard', 'hd'] },
    output_format: { type: 'enum', enum: ['png', 'jpeg'] },
    size: { type: 'enum', enum: ['1024x1024', '1536x1024'] },
    input_references: { min: 0, max: 14 },
    seed: true,
    negative_prompt: true,
  },
  endpoints: openrouterSeedreamEndpointsPath,
};

export const openrouterEditOnlyEndpointsPath =
  '/api/v1/images/models/openai%2Fgpt-image-1/endpoints';

export const openrouterEditOnlyModel = {
  id: 'openai/gpt-image-1',
  name: 'GPT Image 1',
  architecture: {
    output_modalities: ['image'],
    input_modalities: ['image'],
  },
  supported_parameters: {
    input_references: { min: 1, max: 4 },
    aspect_ratio: { type: 'enum', enum: ['1:1', '3:2'] },
    mask: true,
    strength: true,
  },
  endpoints: openrouterEditOnlyEndpointsPath,
};

export const openrouterSeedreamEndpointsResponse = {
  data: [
    {
      id: 'bytedance-seed/seedream-4.5',
      pricing: [
        { billable: 'output_image', unit: 'image', cost_usd: 0.06 },
        { billable: 'output_image', unit: 'image', variant: '2k', cost_usd: 0.09 },
      ],
    },
    {
      id: 'bytedance-seed/seedream-4.5:free',
      pricing: [
        { billable: 'output_image', unit: 'image', cost_usd: 0.05 },
        { billable: 'output_image', unit: 'image', variant: '2k', cost_usd: 0.08 },
        { billable: 'output_image', unit: 'megapixel', cost_usd: 0.02 },
      ],
    },
  ],
};

export const openrouterVeoModel = {
  id: 'google/veo-3.1',
  name: 'Veo 3.1',
  architecture: {
    output_modalities: ['video'],
    input_modalities: [
      { type: 'text' },
      {
        type: 'image',
        supported_inputs: { references: { max: 4 } },
      },
      {
        type: 'video',
        supported_inputs: { references: { max: 2 } },
      },
      { type: 'audio' },
    ],
  },
  required_input_modalities: ['text'],
  supported_frame_images: ['first_frame', 'last_frame'],
  supported_tasks: ['generate', 'edit'],
  supported_durations: [4, 6, 8],
  supported_aspect_ratios: ['16:9', '9:16', '4:3'],
  supported_resolutions: ['720p', '1080p', '4K'],
  generate_audio: true,
  seed: true,
  pricing_skus: {
    duration_seconds_without_audio_720p: 0.1,
    duration_seconds_with_audio_720p: 0.15,
    duration_seconds_720p: 0.12,
    duration_seconds_without_audio_1080p: 0.2,
    duration_seconds_with_audio_1080p: 0.25,
    duration_seconds_without_audio_4k: 0.3,
    duration_seconds_with_audio_4k: 0.4,
    upscale: 9.99,
  },
};

export const openrouterUpscaleVideoModel = {
  id: 'google/veo-3.1-upscale',
  name: 'Veo 3.1 Upscale',
  architecture: {
    output_modalities: ['video'],
    input_modalities: [
      { type: 'image', supported_inputs: { references: { max: 1 } } },
    ],
  },
  required_input_modalities: ['image'],
  supported_frame_images: [],
  supported_durations: [4],
  supported_aspect_ratios: ['16:9'],
  supported_resolutions: ['1080p'],
  generate_audio: false,
  seed: false,
  pricing_skus: {
    upscale: 9.99,
  },
};

export const openrouterModelsResponse = {
  data: [
    openrouterChatModel,
    openrouterSeedreamSummary,
    {
      id: 'google/veo-3.1',
      name: 'Veo 3.1',
      architecture: { output_modalities: ['video'] },
    },
  ],
};

export const openrouterImageModelsResponse = {
  data: [openrouterSeedreamModel, openrouterEditOnlyModel],
};

export const openrouterVideoModelsResponse = {
  data: [openrouterVeoModel, openrouterUpscaleVideoModel],
};
