// "Modo diseño": the administrator walks every screen without spending.
//
// The two paid calls (analizar in analysis.ts, redibujar in redraw.ts) ask
// `simulando()` first and, when it is on, answer from here: nothing leaves the
// browser, nothing is billed. Everything else (straighten, clean, vectorise)
// already runs locally and works for real.

import type { Analisis, ResultadoAnalisis } from './analysis';
import { ErrorApi } from './redraw';

let activo = false;
let fallar = false;

export function configurarSimulacion(opciones: { activo: boolean; fallar: boolean }) {
  activo = opciones.activo;
  fallar = opciones.fallar;
}

export const simulando = () => activo;

/** A wait that a cancel interrupts, like a real request. */
function esperar(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Cancelado', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Cancelado', 'AbortError'));
    });
  });
}

/** Describes the sample logo below, so its boxes land on the right parts. */
export const ANALISIS_EJEMPLO: Analisis = {
  captura: {
    es_foto: false,
    perspectiva: 'ninguna',
    superficie: 'digital',
    simetrico: true,
    esquinas: { sup_izq: { x: 60, y: 40 }, sup_der: { x: 940, y: 40 }, inf_der: { x: 940, y: 960 }, inf_izq: { x: 60, y: 960 } },
  },
  resumen: 'Escudo de un club deportivo: estrella dorada sobre un escudo azul con el nombre en una cinta roja y el año de fundación.',
  tipo: 'escudo',
  elementos: [
    { nombre: 'Escudo', descripcion: 'Escudo de punta redondeada, azul marino con borde dorado doble.', posicion: 'centro', caja: { x0: 200, y0: 150, x1: 800, y1: 880 }, colores: ['#1D3A8A', '#F2B705'], es_foto_real: false },
    { nombre: 'Estrella', descripcion: 'Estrella de cinco puntas, dorada.', posicion: 'arriba centro', caja: { x0: 410, y0: 40, x1: 590, y1: 210 }, colores: ['#F2B705'], es_foto_real: false },
    { nombre: 'Cinta', descripcion: 'Cinta roja horizontal con los extremos en cola de golondrina.', posicion: 'abajo centro', caja: { x0: 90, y0: 610, x1: 910, y1: 740 }, colores: ['#C62828'], es_foto_real: false },
    { nombre: 'Balón', descripcion: 'Balón con volumen y brillo, dibujado de forma realista.', posicion: 'centro del escudo', caja: { x0: 400, y0: 330, x1: 600, y1: 530 }, colores: ['#FFFFFF', '#222222'], es_foto_real: true },
  ],
  textos: [
    { texto: 'CLUB AURORA', forma: 'recta', estilo: 'Sans serif gruesa, mayúsculas', fuentes_parecidas: ['Anton', 'Oswald', 'Bebas Neue'], color: '#FFFFFF', caja: { x0: 170, y0: 630, x1: 830, y1: 720 } },
    { texto: '1987', forma: 'recta', estilo: 'Serif condensada', fuentes_parecidas: ['Roboto Slab', 'Bitter'], color: '#F2B705', caja: { x0: 420, y0: 760, x1: 580, y1: 830 } },
  ],
  paleta: [
    { hex: '#1D3A8A', nombre: 'Azul marino', uso: 'fondo del escudo' },
    { hex: '#F2B705', nombre: 'Dorado', uso: 'estrella, borde y año' },
    { hex: '#C62828', nombre: 'Rojo', uso: 'cinta' },
    { hex: '#FFFFFF', nombre: 'Blanco', uso: 'texto y balón' },
    { hex: '#222222', nombre: 'Negro', uso: 'detalles del balón' },
  ],
  degradados: [{ elemento: 'Balón', tono_claro: '#FFFFFF', tono_oscuro: '#BDBDBD' }],
  calidad: { nitidez: 'nitida', problemas: ['Balón con volumen'], recomendacion: 'Redibujar el balón en plano antes de vectorizar.' },
};

const ERROR_SIMULADO = 'No se pudo completar. Comprueba tu conexión e inténtalo de nuevo en un momento. (error simulado)';

/** The sample analysis as a result (modelo "simulado" marks it in the report). */
export const resultadoEjemplo = (ms = 0): ResultadoAnalisis => ({
  analisis: structuredClone(ANALISIS_EJEMPLO),
  modelo: 'simulado',
  costeUsd: null,
  tokensEntrada: null,
  tokensSalida: null,
  ms,
});

export async function analisisSimulado(signal?: AbortSignal): Promise<ResultadoAnalisis> {
  const inicio = Date.now();
  await esperar(1500, signal);
  if (fallar) throw new Error(ERROR_SIMULADO);
  return resultadoEjemplo(Date.now() - inicio);
}

/**
 * A stand-in for a redraw, made locally: the same image with its colours
 * reduced to a few flat levels, so the next steps have something realistic.
 */
export async function redibujoSimulado(
  imagen: string,
  fondo: 'blanco' | 'transparente',
  signal?: AbortSignal,
): Promise<{ imagen: string; costeUsd: null; ms: number; simulada: true }> {
  const inicio = Date.now();
  await esperar(1200 + Math.random() * 1300, signal);
  if (fallar) throw new ErrorApi(ERROR_SIMULADO, 'SIMULADO', true);
  return { imagen: await aplanar(imagen, fondo, 4), costeUsd: null, ms: Date.now() - inicio, simulada: true };
}

/** Posterise to `niveles` steps per channel, over white unless transparent. */
export async function aplanar(imagen: string, fondo: 'blanco' | 'transparente', niveles: number): Promise<string> {
  const bitmap = await createImageBitmap(await (await fetch(imagen)).blob());
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  if (fondo === 'blanco') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const datos = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const paso = 255 / (niveles - 1);
  for (let i = 0; i < datos.data.length; i += 4) {
    for (let k = 0; k < 3; k++) datos.data[i + k] = Math.round(Math.round(datos.data[i + k] / paso) * paso);
  }
  ctx.putImageData(datos, 0, 0);
  return canvas.toDataURL('image/png');
}

/** The sample logo for "Cargar logo de ejemplo", drawn on the spot (no file to ship). */
export async function crearLogoEjemplo(): Promise<File> {
  const L = 1000;
  const canvas = document.createElement('canvas');
  canvas.width = L;
  canvas.height = L;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, L, L);

  // Shield
  const escudo = new Path2D('M200 150 H800 V560 C800 740 660 840 500 880 C340 840 200 740 200 560 Z');
  c.fillStyle = '#F2B705';
  c.fill(escudo);
  c.save();
  c.translate(500, 515);
  c.scale(0.92, 0.94);
  c.translate(-500, -515);
  c.fillStyle = '#1D3A8A';
  c.fill(escudo);
  c.restore();

  // Star
  c.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 38 : 90;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    c.lineTo(500 + r * Math.cos(a), 125 + r * Math.sin(a));
  }
  c.closePath();
  c.fillStyle = '#F2B705';
  c.fill();

  // Ball with volume (what the redraw would flatten)
  const brillo = c.createRadialGradient(470, 400, 10, 500, 430, 100);
  brillo.addColorStop(0, '#ffffff');
  brillo.addColorStop(1, '#bdbdbd');
  c.fillStyle = brillo;
  c.beginPath();
  c.arc(500, 430, 100, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#222222';
  c.beginPath();
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
    c.lineTo(500 + 34 * Math.cos(a), 430 + 34 * Math.sin(a));
  }
  c.fill();

  // Ribbon with the name
  c.fillStyle = '#9E1F1F';
  c.beginPath();
  c.moveTo(90, 640);
  c.lineTo(190, 640);
  c.lineTo(190, 740);
  c.lineTo(90, 740);
  c.lineTo(130, 690);
  c.closePath();
  c.moveTo(910, 640);
  c.lineTo(810, 640);
  c.lineTo(810, 740);
  c.lineTo(910, 740);
  c.lineTo(870, 690);
  c.closePath();
  c.fill();
  c.fillStyle = '#C62828';
  c.fillRect(160, 615, 680, 110);
  c.fillStyle = '#ffffff';
  c.font = 'bold 76px Arial, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText('CLUB AURORA', 500, 672);
  c.fillStyle = '#F2B705';
  c.font = 'bold 60px Georgia, serif';
  c.fillText('1987', 500, 795);

  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
  return new File([blob], 'logo-ejemplo.png', { type: 'image/png' });
}
