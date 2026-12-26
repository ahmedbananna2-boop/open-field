import type { GenerationKind } from './types.ts';

export interface LookPreset {
  id: string;
  name: string;
  category: string;
  prompt: string;
  kinds: GenerationKind[];
}

export interface CameraMove {
  id: string;
  name: string;
  prompt: string;
}

const BOTH: GenerationKind[] = ['image', 'video'];

export const BUILT_IN_LOOKS: LookPreset[] = [
  { id: 'editorial-daylight', name: 'Editorial Daylight', category: 'lighting', prompt: 'Soft natural daylight from above with clean editorial styling.', kinds: BOTH },
  { id: 'golden-hour-skin', name: 'Golden Hour Skin', category: 'lighting', prompt: 'Warm golden-hour sunlight with a glowing rim light on the skin.', kinds: BOTH },
  { id: 'flash-fashion', name: 'Flash Fashion', category: 'lighting', prompt: 'Direct on-camera flash fashion lighting with crisp bold shadows.', kinds: BOTH },
  { id: 'monochrome-portrait', name: 'Monochrome Portrait', category: 'style', prompt: 'Black-and-white portrait with dramatic chiaroscuro contrast.', kinds: BOTH },
  { id: 'film-noir', name: 'Film Noir', category: 'style', prompt: 'Low-key film noir lighting with deep shadows, haze, and mystery.', kinds: BOTH },
  { id: 'pastel-editorial', name: 'Pastel Editorial', category: 'palette', prompt: 'Soft pastel editorial palette with diffused light and airy tones.', kinds: BOTH },
  { id: 'street-flash', name: 'Street Flash', category: 'style', prompt: 'Candid street photography lit by a harsh direct flash at night.', kinds: BOTH },
  { id: 'studio-beauty', name: 'Studio Beauty', category: 'lighting', prompt: 'Polished studio beauty lighting with soft wraparound key light.', kinds: BOTH },
  { id: 'editorial-bw', name: 'Editorial B&W', category: 'style', prompt: 'High-contrast editorial black-and-white photography with fine grain.', kinds: BOTH },
  { id: 'vintage-70s', name: 'Vintage 70s', category: 'film', prompt: 'Warm 1970s film look with faded colors, soft focus, and light grain.', kinds: BOTH },
  { id: 'super8-memory', name: 'Super 8 Memory', category: 'film', prompt: 'Nostalgic Super 8 film texture with warm flicker, grain, and halation.', kinds: BOTH },
  { id: 'desert-dusk', name: 'Desert Dusk', category: 'lighting', prompt: 'Amber desert dusk with long shadows and a warm rose-colored sky.', kinds: BOTH },
  { id: 'nordic-minimal', name: 'Nordic Minimal', category: 'style', prompt: 'Cool Nordic minimalism with pale daylight and muted natural tones.', kinds: BOTH },
  { id: 'neon-night', name: 'Neon Night', category: 'lighting', prompt: 'Neon-lit night scene with saturated magenta and cyan reflections.', kinds: BOTH },
  { id: 'oil-paint', name: 'Oil Paint', category: 'art', prompt: 'Expressive oil painting with visible brushstrokes and rich texture.', kinds: BOTH },
  { id: 'watercolor-wash', name: 'Watercolor Wash', category: 'art', prompt: 'Delicate watercolor illustration with soft washes and paper texture.', kinds: BOTH },
  { id: 'risograph-print', name: 'Risograph Print', category: 'art', prompt: 'Risograph print with grainy spot colors and slight misregistration.', kinds: BOTH },
  { id: 'claymation', name: 'Claymation', category: 'art', prompt: 'Handmade claymation still with tactile clay textures and soft studio light.', kinds: BOTH },
  { id: 'anime-cel', name: 'Anime Cel', category: 'art', prompt: 'Hand-drawn anime cel style with crisp linework and painted backgrounds.', kinds: BOTH },
  { id: 'graphic-novel', name: 'Graphic Novel', category: 'art', prompt: 'Bold graphic novel illustration with inked outlines and dramatic shading.', kinds: BOTH },
  { id: 'product-studio', name: 'Product Studio', category: 'commercial', prompt: 'Clean studio product photography with soft reflections and neutral backdrop.', kinds: BOTH },
  { id: 'product-lifestyle', name: 'Product Lifestyle', category: 'commercial', prompt: 'Natural lifestyle product photography in warm daylight with real context.', kinds: BOTH },
  { id: 'architectural-noon', name: 'Architectural Noon', category: 'commercial', prompt: 'Architectural photography at noon with crisp geometric shadows and clean lines.', kinds: BOTH },
  { id: 'dream-bloom', name: 'Dream Bloom', category: 'style', prompt: 'Dreamy bloom effect with soft focus, pastel haze, and glowing highlights.', kinds: BOTH },
];

export const BUILT_IN_CAMERA_MOVES: CameraMove[] = [
  { id: 'static-lock', name: 'Static Lock', prompt: 'The camera stays locked off in a static frame.' },
  { id: 'slow-push-in', name: 'Slow Push In', prompt: 'The camera pushes in slowly toward the subject.' },
  { id: 'pull-back', name: 'Pull Back', prompt: 'The camera pulls back gradually to reveal the scene.' },
  { id: 'dolly-left', name: 'Dolly Left', prompt: 'The camera dollies smoothly to the left.' },
  { id: 'dolly-right', name: 'Dolly Right', prompt: 'The camera dollies smoothly to the right.' },
  { id: 'orbit-left', name: 'Orbit Left', prompt: 'The camera orbits left around the subject.' },
  { id: 'orbit-right', name: 'Orbit Right', prompt: 'The camera orbits right around the subject.' },
  { id: 'crane-up', name: 'Crane Up', prompt: 'The camera cranes upward, rising above the subject.' },
  { id: 'crane-down', name: 'Crane Down', prompt: 'The camera cranes downward, lowering toward the subject.' },
  { id: 'handheld-follow', name: 'Handheld Follow', prompt: 'The camera follows the subject with a subtle handheld motion.' },
  { id: 'tracking-side', name: 'Tracking Side', prompt: 'The camera tracks alongside the subject from left to right.' },
  { id: 'whip-pan', name: 'Whip Pan', prompt: 'The camera whips quickly across the scene, blurring the motion.' },
  { id: 'crash-zoom', name: 'Crash Zoom', prompt: 'The camera snaps into a rapid crash zoom toward the subject.' },
  { id: 'aerial-rise', name: 'Aerial Rise', prompt: 'The camera rises like a drone, revealing the landscape from above.' },
  { id: 'drone-orbit', name: 'Drone Orbit', prompt: 'The camera orbits the subject in a smooth aerial drone arc.' },
  { id: 'bullet-time', name: 'Bullet Time', prompt: 'The camera circles the frozen subject in bullet-time.' },
];

export const LOOKS_BY_ID: Record<string, LookPreset> = Object.fromEntries(
  BUILT_IN_LOOKS.map((look) => [look.id, look]),
);

export const CAMERA_MOVES_BY_ID: Record<string, CameraMove> = Object.fromEntries(
  BUILT_IN_CAMERA_MOVES.map((move) => [move.id, move]),
);
