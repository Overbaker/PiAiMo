// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { argbFromHex, customColor, DynamicScheme, hexFromArgb, Hct, MaterialDynamicColors, TonalPalette, Variant } from '@material/material-color-utilities';

/** The one source color every interface color derives from. */
export const SOURCE_COLOR = '#1a73e8';
/** Status colors are harmonized toward the source color as M3 custom colors. */
const statusColors = { success: '#1e8e3e', warning: '#f29900' } as const;

const roles = [
  'primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer',
  'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
  'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer',
  'error', 'onError', 'errorContainer', 'onErrorContainer',
  'background', 'onBackground', 'surface', 'surfaceDim', 'surfaceBright', 'surfaceVariant', 'onSurface', 'onSurfaceVariant',
  'surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer', 'surfaceContainerHigh', 'surfaceContainerHighest',
  'outline', 'outlineVariant', 'shadow', 'scrim', 'inverseSurface', 'inverseOnSurface', 'inversePrimary',
] as const;

const kebab = (value: string): string => value.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());

/**
 * Light scheme from the source color: the primary palette keeps the source hue and chroma so the
 * brand blue stays faithful, and neutrals are achromatic like the Stitch greys.
 */
export function m3Colors(source = SOURCE_COLOR): Record<string, string> {
  const hct = Hct.fromInt(argbFromHex(source));
  const scheme = new DynamicScheme({
    sourceColorHct: hct, variant: Variant.TONAL_SPOT, contrastLevel: 0, isDark: false,
    primaryPalette: TonalPalette.fromHct(hct),
    secondaryPalette: TonalPalette.fromHueAndChroma(hct.hue, 16),
    tertiaryPalette: TonalPalette.fromHueAndChroma((hct.hue + 60) % 360, 24),
    neutralPalette: TonalPalette.fromHueAndChroma(hct.hue, 0),
    neutralVariantPalette: TonalPalette.fromHueAndChroma(hct.hue, 0),
  });
  const colors: Record<string, string> = {};
  for (const role of roles) colors[kebab(role)] = hexFromArgb(MaterialDynamicColors[role].getArgb(scheme));
  for (const [name, value] of Object.entries(statusColors)) {
    const group = customColor(argbFromHex(source), { name, value: argbFromHex(value), blend: true }).light;
    colors[name] = hexFromArgb(group.color); colors[`on-${name}`] = hexFromArgb(group.onColor);
    colors[`${name}-container`] = hexFromArgb(group.colorContainer); colors[`on-${name}-container`] = hexFromArgb(group.onColorContainer);
  }
  return colors;
}

/** The generated stylesheet: every color, elevation and type token the interface may reference. */
export function m3TokenCss(source = SOURCE_COLOR): string {
  const colors = m3Colors(source);
  const shadow = (percent: number) => `color-mix(in srgb, var(--md-sys-color-shadow) ${percent}%, transparent)`;
  const lines = [
    ...Object.entries(colors).map(([name, value]) => `  --md-sys-color-${name}: ${value};`),
    `  --md-sys-elevation-level1: 0 1px 2px ${shadow(10)}, 0 1px 3px 1px ${shadow(6)};`,
    `  --md-sys-elevation-level2: 0 4px 16px ${shadow(6)}, 0 1px 3px ${shadow(4)};`,
    `  --md-sys-elevation-level3: 0 6px 24px ${shadow(14)}, 0 1px 4px ${shadow(8)};`,
    `  --md-sys-typescale-headline-font: 'Google Sans', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;`,
    `  --md-sys-typescale-body-font: 'Google Sans Text', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;`,
  ];
  return `/* Generated from ${source} by @material/material-color-utilities. Do not edit. */\n:root {\n${lines.join('\n')}\n}\n`;
}
