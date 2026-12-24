import { SHADER_PRESETS, type ShaderPresetId } from "./webgpu/types.ts";

const SHADER_STORAGE_KEY = "suyori.player.shaderPreset";
const HDR_OUTPUT_STORAGE_KEY = "suyori.player.hdrOutput";

export function readSavedShaderPreset(): ShaderPresetId {
  try {
    const raw = window.localStorage.getItem(SHADER_STORAGE_KEY);
    if (SHADER_PRESETS.some((p) => p.id === raw)) return raw as ShaderPresetId;
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return "off";
}

export function writeSavedShaderPreset(preset: ShaderPresetId): void {
  try {
    window.localStorage.setItem(SHADER_STORAGE_KEY, preset);
  } catch {
    // Ignore storage access errors.
  }
}

export function readSavedHdrOutput(): boolean {
  try {
    const raw = window.localStorage.getItem(HDR_OUTPUT_STORAGE_KEY);
    if (raw === "false") return false;
  } catch {
    // Ignore storage access errors.
  }
  return true;
}

export function writeSavedHdrOutput(enabled: boolean): void {
  try {
    window.localStorage.setItem(HDR_OUTPUT_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage access errors.
  }
}
