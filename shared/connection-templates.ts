import type { AdapterKind } from './types.ts';

export interface ConnectionTemplate {
  id: string;
  adapter: AdapterKind;
  name: string;
  baseUrl: string;
  requiresKey: boolean;
  hint: string;
}

export const CONNECTION_TEMPLATES: readonly ConnectionTemplate[] = [
  {
    id: 'openrouter',
    adapter: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    hint: 'Create an API key at openrouter.ai/keys, then paste it here.',
  },
  {
    id: 'lmstudio',
    adapter: 'openai',
    name: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    requiresKey: false,
    hint: 'Start the LM Studio local server and enable its OpenAI-compatible API.',
  },
  {
    id: 'llamacpp',
    adapter: 'openai',
    name: 'llama.cpp',
    baseUrl: 'http://localhost:8080/v1',
    requiresKey: false,
    hint: 'Run llama-server with an OpenAI-compatible endpoint on port 8080.',
  },
  {
    id: 'sdcpp',
    adapter: 'openai',
    name: 'stable-diffusion.cpp',
    baseUrl: 'http://localhost:7860/v1',
    requiresKey: false,
    hint: 'Run stable-diffusion.cpp server on port 7860.',
  },
  {
    id: 'ollama',
    adapter: 'openai',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    requiresKey: false,
    hint: 'Run Ollama locally; its OpenAI-compatible endpoint is on port 11434.',
  },
  {
    id: 'custom',
    adapter: 'openai',
    name: 'Custom server',
    baseUrl: '',
    requiresKey: false,
    hint: 'Enter the base URL of any OpenAI-compatible server (ending in /v1).',
  },
];
