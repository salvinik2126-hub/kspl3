(function () {
  'use strict';

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function rgbToHex(r, g, b) {
    return (
      '#' +
      [r, g, b]
        .map((c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, '0'))
        .join('')
    ).toUpperCase();
  }

  function hexToRgb(hex) {
    const clean = String(hex || '').replace('#', '');
    if (clean.length === 3) {
      return {
        r: parseInt(clean[0] + clean[0], 16),
        g: parseInt(clean[1] + clean[1], 16),
        b: parseInt(clean[2] + clean[2], 16),
      };
    }
    if (clean.length === 6) {
      return {
        r: parseInt(clean.slice(0, 2), 16),
        g: parseInt(clean.slice(2, 4), 16),
        b: parseInt(clean.slice(4, 6), 16),
      };
    }
    return { r: 10, g: 34, b: 64 };
  }

  function shadeHex(hex, amount) {
    const { r, g, b } = hexToRgb(hex);
    if (amount < 0) {
      const f = 1 + amount;
      return rgbToHex(r * f, g * f, b * f);
    }
    return rgbToHex(r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount);
  }

  function luminance(hex) {
    const { r, g, b } = hexToRgb(hex);
    const a = [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
  }

  function bestTextColor(bgHex) {
    return luminance(bgHex) > 0.42 ? '#0A2240' : '#FDF6D8';
  }

  /**
   * Extract dominant dark/primary, light/secondary, and vibrant accent colors from any logo image URL or DataURL.
   */
  function extractPaletteFromImage(imageSrc) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const size = 96;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, size, size);
          const { data } = ctx.getImageData(0, 0, size, size);

          const buckets = new Map();
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const a = data[i + 3];
            if (a < 150) continue;
            // Ignore near pure white background pixels
            if (r > 246 && g > 246 && b > 246) continue;

            const qr = Math.round(r / 16) * 16;
            const qg = Math.round(g / 16) * 16;
            const qb = Math.round(b / 16) * 16;
            const key = `${qr},${qg},${qb}`;
            const prev = buckets.get(key) || { r: 0, g: 0, b: 0, count: 0 };
            prev.r += r;
            prev.g += g;
            prev.b += b;
            prev.count += 1;
            buckets.set(key, prev);
          }

          if (buckets.size === 0) {
            return resolve(null);
          }

          const colors = Array.from(buckets.values())
            .map((c) => {
              const r = c.r / c.count;
              const g = c.g / c.count;
              const b = c.b / c.count;
              const hex = rgbToHex(r, g, b);
              const max = Math.max(r, g, b);
              const min = Math.min(r, g, b);
              const sat = max === 0 ? 0 : (max - min) / max;
              return { hex, lum: luminance(hex), sat, count: c.count };
            })
            .sort((a, b) => b.count - a.count);

          const darkCandidates = colors.filter((c) => c.lum < 0.28);
          const lightCandidates = colors.filter((c) => c.lum >= 0.45);
          const vividCandidates = [...colors].sort((a, b) => b.sat * Math.sqrt(b.count) - a.sat * Math.sqrt(a.count));

          const primary = (darkCandidates[0] || colors[0]).hex;
          const secondary = (lightCandidates[0] || { hex: '#FDF6D8' }).hex;
          const vivid = vividCandidates[0];
          const accent =
            vivid && vivid.sat > 0.28 && vivid.hex !== primary
              ? vivid.hex
              : shadeHex(secondary, -0.1);

          resolve({
            primary,
            primaryDark: shadeHex(primary, -0.32),
            surface: shadeHex(primary, 0.08),
            secondary,
            accent: luminance(accent) < 0.22 ? '#E2C063' : accent,
            accentText: bestTextColor(luminance(accent) < 0.22 ? '#E2C063' : accent),
            textOnPrimary: bestTextColor(primary),
          });
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = imageSrc;
    });
  }

  function applyTheme(theme) {
    if (!theme) return;
    const root = document.documentElement;
    const primary = theme.primary || '#0A2240';
    const primaryDark = theme.primaryDark || shadeHex(primary, -0.32);
    const surface = theme.surface || shadeHex(primary, 0.08);
    const secondary = theme.secondary || '#FDF6D8';
    const accent = theme.accent || '#E2C063';
    const accentText = theme.accentText || bestTextColor(accent);
    const textOnPrimary = theme.textOnPrimary || bestTextColor(primary);

    root.style.setProperty('--brand-primary', primary);
    root.style.setProperty('--brand-primary-dark', primaryDark);
    root.style.setProperty('--brand-surface', surface);
    root.style.setProperty('--brand-surface-elevated', shadeHex(primary, 0.14));
    root.style.setProperty('--brand-secondary', secondary);
    root.style.setProperty('--brand-accent', accent);
    root.style.setProperty('--brand-accent-text', accentText);
    root.style.setProperty('--brand-text', textOnPrimary);

    const pRgb = hexToRgb(primary);
    const aRgb = hexToRgb(accent);
    const sRgb = hexToRgb(secondary);
    root.style.setProperty('--brand-primary-rgb', `${pRgb.r}, ${pRgb.g}, ${pRgb.b}`);
    root.style.setProperty('--brand-accent-rgb', `${aRgb.r}, ${aRgb.g}, ${aRgb.b}`);
    root.style.setProperty('--brand-secondary-rgb', `${sRgb.r}, ${sRgb.g}, ${sRgb.b}`);
  }

  window.KSPLTheme = {
    extractPaletteFromImage,
    applyTheme,
    shadeHex,
    bestTextColor,
  };
})();
