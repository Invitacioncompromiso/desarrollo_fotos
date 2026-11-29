import React, { useEffect, useState } from 'react';
import clsx from 'clsx';

import {
  FontCategory,
  FontMatch,
  Ink,
  allVariants,
  catalog,
  categoryLabels,
  extractInk,
  findVariant,
  loadFont,
  matchFonts,
  textToSvg,
  variantKey,
  variantLabel,
} from './fonts';
import { Box, Raster, rasterToCanvas } from './imageTools';
import { detectText } from './ocr';

export interface TextItem {
  id: number;
  text: string;
  confidence: number;
  ocrBox: Box;
  ink: Ink | null;
  cropUrl: string | null;
  matches: FontMatch[];
  fontKey: string | null;
  /** Erase the letters from the trace and draw them with the chosen font. */
  replace: boolean;
  status: 'idle' | 'matching' | 'done' | 'error';
  progress: number;
  error?: string;
}

/** A match good enough to replace the letters without asking. */
const AUTO_REPLACE = 0.55;

let nextItemId = 1;

function cropToUrl(raster: Raster, box: Box): string {
  const canvas = rasterToCanvas(raster);
  const crop = document.createElement('canvas');
  crop.width = Math.max(1, box.x1 - box.x0);
  crop.height = Math.max(1, box.y1 - box.y0);
  crop.getContext('2d')!.drawImage(canvas, box.x0, box.y0, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return crop.toDataURL();
}

/** SVG paths for every line that is set to be replaced. */
export async function buildTextSvg(items: TextItem[]): Promise<string> {
  const parts = await Promise.all(
    items.map(async (item) => {
      if (!item.replace || !item.ink || !item.fontKey || !item.text.trim()) return '';
      const variant = findVariant(item.fontKey);
      if (!variant) return '';
      try {
        return textToSvg(await loadFont(variant), item.text, item.ink.box, item.ink.color);
      } catch {
        return '';
      }
    }),
  );
  return parts.filter(Boolean).join('\n');
}

export default function TextPanel({
  raster,
  items,
  setItems,
}: {
  raster: Raster | null;
  items: TextItem[];
  setItems: React.Dispatch<React.SetStateAction<TextItem[]>>;
}) {
  const [detecting, setDetecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<FontCategory[]>(
    Object.keys(categoryLabels) as FontCategory[],
  );

  const update = (id: number, patch: Partial<TextItem>) =>
    setItems((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));

  async function runMatch(item: TextItem) {
    if (!item.ink || !item.text.trim()) return;
    update(item.id, { status: 'matching', progress: 0, error: undefined });
    try {
      const matches = await matchFonts(item.text, item.ink, allVariants(categories), (done, total) =>
        update(item.id, { progress: done / total }),
      );
      if (!matches.length) throw new Error('No se pudo descargar ninguna fuente. ¿Hay conexión a internet?');
      const best = matches[0];
      update(item.id, {
        matches,
        fontKey: best.key,
        replace: best.score >= AUTO_REPLACE,
        status: 'done',
        progress: 1,
      });
    } catch (cause) {
      update(item.id, { status: 'error', error: cause instanceof Error ? cause.message : String(cause) });
    }
  }

  async function detect() {
    if (!raster) return;
    setDetecting(true);
    setError(null);
    try {
      const lines = await detectText(raster);
      const found: TextItem[] = lines.map((line) => {
        const ink = extractInk(raster, line.box);
        return {
          id: nextItemId++,
          text: line.text,
          confidence: line.confidence,
          ocrBox: line.box,
          ink,
          cropUrl: ink ? cropToUrl(raster, ink.box) : null,
          matches: [],
          fontKey: null,
          replace: false,
          status: 'idle',
          progress: 0,
        };
      });
      setItems(found);
      if (!found.length) setError('No se encontró texto legible. Prueba a mejorar la imagen (ampliar, contraste) y vuelve a detectar.');
      // One line at a time, so the downloads and the CPU are not split N ways.
      for (const item of found) await runMatch(item);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falló la detección de texto.');
    } finally {
      setDetecting(false);
    }
  }

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Texto y fuentes</h2>
          <p className="mt-1 max-w-xl text-xs text-slate-500">
            Busca letras en la imagen, compara cada línea con {catalog.length} familias de Google Fonts y
            las dibuja con la fuente elegida en lugar de trazarlas como manchas.
          </p>
        </div>
        <button
          type="button"
          disabled={!raster || detecting}
          onClick={() => void detect()}
          className="rounded-md bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 transition disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
        >
          {detecting ? 'Analizando…' : items.length ? 'Volver a detectar' : 'Detectar texto'}
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {(Object.keys(categoryLabels) as FontCategory[]).map((category) => (
          <label key={category} className="flex items-center gap-1.5 text-xs text-slate-400">
            <input
              type="checkbox"
              className="accent-sky-500"
              checked={categories.includes(category)}
              onChange={(event) =>
                setCategories((list) =>
                  event.target.checked ? [...list, category] : list.filter((c) => c !== category),
                )
              }
            />
            {categoryLabels[category]}
          </label>
        ))}
      </div>

      {error && <p className="mt-3 text-xs text-amber-300">{error}</p>}

      <div className="mt-4 space-y-3">
        {items.map((item) => (
          <TextRow key={item.id} item={item} update={(patch) => update(item.id, patch)} rematch={() => void runMatch(item)} />
        ))}
      </div>
    </div>
  );
}

function TextRow({
  item,
  update,
  rematch,
}: {
  item: TextItem;
  update: (patch: Partial<TextItem>) => void;
  rematch: () => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const top = item.matches.slice(0, 8);
  const topKeys = new Set(top.map((match) => match.key));
  const chosen = item.matches.find((match) => match.key === item.fontKey);
  const family = item.fontKey ? findVariant(item.fontKey)?.entry.family : null;

  useEffect(() => {
    let live = true;
    const variant = item.fontKey ? findVariant(item.fontKey) : null;
    if (!variant || !item.ink || !item.text.trim()) {
      setPreview(null);
      return;
    }
    const { box } = item.ink;
    const w = box.x1 - box.x0;
    const h = box.y1 - box.y0;
    loadFont(variant)
      .then((font) => {
        if (!live) return;
        const local = { x0: 0, y0: 0, x1: w, y1: h };
        setPreview(
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${textToSvg(font, item.text, local, item.ink!.color)}</svg>`,
        );
      })
      .catch(() => live && setPreview(null));
    return () => {
      live = false;
    };
  }, [item.fontKey, item.text, item.ink]);

  return (
    <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Swatch title="En la imagen">
          {item.cropUrl ? <img src={item.cropUrl} alt="" className="max-h-16 max-w-full object-contain" /> : '—'}
        </Swatch>
        <Swatch title={family ? `Con ${family}` : 'Con la fuente'}>
          {preview ? (
            <div className="h-16 w-full [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: preview }} />
          ) : (
            '—'
          )}
        </Swatch>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <label className="block text-xs text-slate-400">
          Texto (corrígelo si el OCR se equivocó)
          <input
            value={item.text}
            onChange={(event) => update({ text: event.target.value })}
            className="mt-1 w-full rounded-sm border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100"
          />
        </label>

        <label className="block text-xs text-slate-400">
          Fuente {chosen && <span className="text-slate-500">· parecido {(chosen.score * 100).toFixed(0)}%</span>}
          <select
            value={item.fontKey ?? ''}
            onChange={(event) => update({ fontKey: event.target.value || null })}
            className="mt-1 w-full rounded-sm border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100"
          >
            <option value="">— elegir —</option>
            {top.length > 0 && (
              <optgroup label="Más parecidas">
                {top.map((match) => (
                  <option key={match.key} value={match.key}>
                    {match.label} · {(match.score * 100).toFixed(0)}%
                  </option>
                ))}
              </optgroup>
            )}
            {(Object.keys(categoryLabels) as FontCategory[]).map((category) => (
              <optgroup key={category} label={categoryLabels[category]}>
                {allVariants([category])
                  .filter((variant) => !topKeys.has(variantKey(variant)))
                  .map((variant) => (
                    <option key={variantKey(variant)} value={variantKey(variant)}>
                      {variantLabel(variant)}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={rematch}
          disabled={item.status === 'matching' || !item.ink}
          className="rounded-md border border-slate-700 px-3 py-1.5 text-xs transition hover:border-slate-500 disabled:opacity-50"
        >
          {item.status === 'matching' ? `Comparando ${Math.round(item.progress * 100)}%` : 'Volver a comparar'}
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <label className={clsx('flex items-center gap-2', !item.ink && 'opacity-50')}>
          <input
            type="checkbox"
            className="accent-sky-500"
            disabled={!item.ink || !item.fontKey}
            checked={item.replace}
            onChange={(event) => update({ replace: event.target.checked })}
          />
          Reemplazar estas letras por la fuente en el SVG
        </label>
        {family && (
          <a
            className="text-sky-400 hover:underline"
            href={`https://fonts.google.com/specimen/${family.replace(/ /g, '+')}`}
            target="_blank"
            rel="noreferrer"
          >
            Ver {family} en Google Fonts
          </a>
        )}
        <a
          className="text-slate-400 hover:underline"
          href="https://www.myfonts.com/pages/whatthefont"
          target="_blank"
          rel="noreferrer"
          title="Servicio externo: subes tú la imagen manualmente"
        >
          ¿No aparece? Prueba WhatTheFont
        </a>
        <span className="text-slate-600">OCR {Math.round(item.confidence)}%</span>
      </div>

      {item.error && <p className="mt-2 text-xs text-rose-300">{item.error}</p>}
      {!item.ink && <p className="mt-2 text-xs text-amber-300">No se pudieron separar las letras del fondo en esta línea.</p>}
    </div>
  );
}

function Swatch({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[11px] uppercase tracking-wide text-slate-500">{title}</div>
      <div className="flex h-20 items-center justify-center rounded-sm bg-[conic-gradient(#1e293b_90deg,transparent_90deg_180deg,#1e293b_180deg_270deg,transparent_270deg)] bg-size-[12px_12px] p-2 text-slate-600">
        {children}
      </div>
    </div>
  );
}
