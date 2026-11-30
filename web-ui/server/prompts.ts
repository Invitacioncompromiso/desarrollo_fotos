// The instructions sent to the AI, as editable templates (phase 2c).
//
// Each prompt has a built-in default (version 0) and a linear history of
// versions saved from the developer panel; one of them is published. The
// redraw instruction is assembled here, on the server, from the reviewed
// analysis: customers send the analysis and their requested changes, never the
// instruction itself.
//
// Template syntax, kept small on purpose:
//   {{variable}}                 the value (empty → nothing)
//   {{#si variable}}…{{/si}}     included when the variable is true / not empty
//   {{#no variable}}…{{/no}}     included when it is false / empty
// A line left empty only because of a missing value or a skipped block is
// removed, and runs of blank lines collapse to one.

import { bd } from './db';
import { registrarCambio } from './config';

export type IdPrompt = 'analisis' | 'redibujo_fiel' | 'redibujo_creativo' | 'foto';

interface Variable {
  nombre: string;
  ayuda: string;
  /** Conditions only (true/false), not meant to be printed. */
  logica?: boolean;
}

const VARIABLES_REDIBUJO: Variable[] = [
  { nombre: 'foto', ayuda: 'El bloque «Fotos de logos físicos» ya montado, o vacío si la imagen no es una foto.' },
  { nombre: 'resumen', ayuda: 'Qué es el logo, según el análisis.' },
  { nombre: 'elementos', ayuda: 'Lista de elementos: «- nombre (posición): descripción», uno por línea.' },
  { nombre: 'partes_foto', ayuda: 'Elementos dibujados de forma fotográfica, separados por comas.' },
  { nombre: 'textos', ayuda: 'Lista de textos: «- "TEXTO" — forma, estilo, color», uno por línea.' },
  { nombre: 'colores', ayuda: 'Paleta: «#hex (nombre)», separados por comas.' },
  { nombre: 'degradados', ayuda: 'Degradados reducidos a dos tonos: «- elemento: claro and oscuro», uno por línea.' },
  { nombre: 'pedido', ayuda: 'Lo que escribió el cliente en «Indicaciones extra» o «Cambios que quieres».' },
  { nombre: 'simetrico', ayuda: 'El diseño es simétrico izquierda-derecha.', logica: true },
  { nombre: 'transparente', ayuda: 'El cliente pidió fondo transparente (si no, blanco).', logica: true },
];

const VARIABLES_FOTO: Variable[] = [
  { nombre: 'superficie', ayuda: 'Dónde está el logo: « on a flat surface (…)», « printed or embroidered on fabric», « on a curved object».' },
  { nombre: 'enderezada', ayuda: 'El cliente enderezó la foto en el paso «Enderezar».', logica: true },
  { nombre: 'tela', ayuda: 'El logo está sobre tela.', logica: true },
  { nombre: 'curva', ayuda: 'El logo está sobre un objeto curvo.', logica: true },
];

const ANALISIS = `Eres un diseñador gráfico experto en vectorizar logos para Illustrator y CorelDRAW.
Analiza la imagen y devuelve SOLO el JSON pedido, en español. Lo usará un programa para redibujar el logo en vector plano sin perder el diseño.

- resumen: una o dos frases sobre qué es el logo.
- tipo: logo, emblema, escudo, icono, sello, ilustración, mascota, etc.
- elementos: TODOS los elementos visuales separables (p. ej. sol, escudo, laurel izquierdo, laurel derecho, fusil, sable, lazo, banda, estrella). Elementos repetidos o simétricos van por separado. Para cada uno: nombre corto, descripción de su forma (la suficiente para redibujarlo), posición ("arriba centro", "detrás del escudo, izquierda"...), colores principales en hex, y es_foto_real=true si está dibujado de forma fotográfica o con volumen realista (habrá que convertirlo a ilustración plana).
- caja: rectángulo aproximado del elemento o texto en coordenadas normalizadas 0-1000 (x0,y0 = esquina superior izquierda; x1,y1 = inferior derecha; 0,0 = esquina superior izquierda de la imagen).
- textos: cada bloque de texto tal como está escrito (respeta mayúsculas y tildes; si una letra es ilegible, da tu mejor lectura). forma: recta, arco_superior (texto curvado hacia arriba, como sobre un círculo), arco_inferior, circular, ondulada, vertical o inclinada. estilo: descripción tipográfica (serif/sans/slab/script, peso, condensada...). fuentes_parecidas: 3-5 familias, preferentemente de Google Fonts.
- paleta: los colores planos que usaría un diseñador (normalmente 3-10), sin tonos intermedios de antialias, ruido o compresión. nombre y uso de cada uno.
- degradados: cada zona con degradado, brillo o volumen, reducida a dos tonos (claro y oscuro).
- calidad: nitidez de la imagen, problemas (borrosa, compresión JPG, fondo, partes fotográficas...) y una recomendación breve para vectorizarla.
- captura: cómo se obtuvo la imagen.
  · es_foto: true si es una FOTO de un logo físico (hecha con móvil o cámara: pared, cartel, camiseta, taza, papel impreso...), false si es un archivo digital o captura de pantalla.
  · perspectiva: "ninguna" si el logo se ve de frente; "leve" si está algo inclinado o girado; "fuerte" si se ve claramente en ángulo (trapecio).
  · superficie: "digital" (archivo o pantalla), "plana" (pared, papel, cartel, vidrio), "tela" (camiseta, gorra, bandera) o "curva" (taza, botella).
  · simetrico: true si el DISEÑO del logo es simétrico izquierda-derecha (aunque la foto no lo parezca por el ángulo).
  · esquinas: las 4 esquinas del plano donde está el logo, en coordenadas 0-1000 de la imagen, siguiendo la perspectiva: el rectángulo que, visto de frente, enmarca el logo completo con un pequeño margen (si está en un cartel o papel rectangular, usa sus esquinas). Si no hay perspectiva, da el rectángulo que enmarca el logo.`;

// Seedream has no negative prompt and follows positive descriptions best, so
// every rule says what the result IS rather than what it must not contain.
const CUERPO_COMUN = `{{#si resumen}}What it is: {{resumen}}{{/si}}

{{#si elementos}}Elements that must all be present and recognisable:
{{elementos}}{{/si}}

{{#si partes_foto}}These parts are drawn as flat cartoon-style illustration with solid fills and clean shapes, keeping their exact silhouette and design: {{partes_foto}}.{{/si}}

{{#si textos}}Text reads exactly as follows (same letters, same style, same placement):
{{textos}}{{/si}}
`;

const ESTILO = `Style: every region is one solid flat color with crisp sharp edges, smooth even curves and clean uniform outlines. Lighting is even and flat, like a printed sticker.
Fine detail is simplified into a few bold shapes: sun rays, sword hilts, wood and metal parts are plain solid shapes with smooth interiors, so the result traces into clean vector paths with few nodes.
{{#si transparente}}The logo sits on a transparent background.{{/si}}{{#no transparente}}The logo sits alone, centered, on a plain pure white background (#FFFFFF).{{/no}}`;

const FIEL = `Redraw this exact logo as a clean, flat vector-style graphic, like a professional logo rebuilt in Adobe Illustrator.
{{foto}}
Every shape keeps its true proportions: circles are perfect circles, straight edges are perfectly straight, parallel lines stay parallel.
{{#si simetrico}}The design is perfectly symmetric left-to-right, both halves mirror images of each other.{{/si}}
The composition, layout, proportions and position of every element stay exactly as in the original, with the same number of parts (leaves, rays, stripes, letters).
${CUERPO_COMUN}
{{#si colores}}The color palette is exactly these flat colors: {{colores}}.{{/si}}
{{#si degradados}}Every gradient, shine or bevel becomes exactly TWO flat tones (one light, one dark), with a crisp edge between them:
{{degradados}}{{/si}}

${ESTILO}

{{#si pedido}}Additional instructions from the user (within the original design): {{pedido}}{{/si}}`;

const CREATIVO = `Redraw this logo as a clean, flat vector-style graphic, like a professional logo rebuilt in Adobe Illustrator, applying the requested changes below.

REQUESTED CHANGES (highest priority, apply them fully even where they add, remove or alter elements): {{pedido}}
Everything not affected by these changes keeps the original design.

{{foto}}
Every shape keeps its true proportions: circles are perfect circles, straight edges are perfectly straight, parallel lines stay parallel.
{{#si simetrico}}The design is perfectly symmetric left-to-right, both halves mirror images of each other.{{/si}}
Apart from the requested changes, the composition, layout and proportions of the existing elements stay as in the original.
${CUERPO_COMUN}
{{#si colores}}The color palette is these flat colors: {{colores}}, plus any colors the requested changes call for.{{/si}}
{{#si degradados}}Every gradient, shine or bevel becomes exactly TWO flat tones (one light, one dark), with a crisp edge between them:
{{degradados}}{{/si}}

${ESTILO}`;

const FOTO = `The input is a phone photo of a physical logo{{superficie}}. The output is the logo alone as a straight-on, front-facing, perfectly flat graphic, as if exported from the original design file.
{{#si enderezada}}The photo has already been straightened to a frontal view; keep exactly this framing and orientation.{{/si}}{{#no enderezada}}The camera angle is corrected so the logo faces the viewer squarely, with its true shape.{{/no}}
{{#si tela}}Fabric folds, stretching and seams are smoothed out so the design lies perfectly flat.{{/si}}
{{#si curva}}The curvature of the object is unwrapped so the design lies perfectly flat.{{/si}}
Surface texture, fabric weave, reflections, glare, camera lighting and shadows all become clean, flat, uniform color.`;

export interface DefinicionPrompt {
  id: IdPrompt;
  titulo: string;
  descripcion: string;
  /** Who reads it, shown in the panel. */
  destino: 'analisis' | 'redibujo';
  variables: Variable[];
  porDefecto: string;
}

export const DEFINICIONES: DefinicionPrompt[] = [
  {
    id: 'analisis',
    titulo: 'Análisis',
    descripcion: 'Instrucción de sistema del análisis. La estructura del resultado (campos del JSON) la fija el programa; aquí se ajusta qué y cómo describe.',
    destino: 'analisis',
    variables: [],
    porDefecto: ANALISIS,
  },
  {
    id: 'redibujo_fiel',
    titulo: 'Redibujo fiel',
    descripcion: 'Modo «Fiel»: copia exacta del diseño. Las indicaciones del cliente solo ajustan detalles.',
    destino: 'redibujo',
    variables: VARIABLES_REDIBUJO,
    porDefecto: FIEL,
  },
  {
    id: 'redibujo_creativo',
    titulo: 'Redibujo creativo',
    descripcion: 'Modo «Creativo» con cambios escritos por el cliente: sus cambios mandan. Sin cambios escritos se usa el fiel.',
    destino: 'redibujo',
    variables: VARIABLES_REDIBUJO,
    porDefecto: CREATIVO,
  },
  {
    id: 'foto',
    titulo: 'Fotos de logos físicos',
    descripcion: 'Bloque que se inserta en {{foto}} cuando el análisis detecta una foto de móvil (pared, camiseta, taza…).',
    destino: 'redibujo',
    variables: VARIABLES_FOTO,
    porDefecto: FOTO,
  },
];

export const esIdPrompt = (id: unknown): id is IdPrompt => DEFINICIONES.some((d) => d.id === id);
const definicion = (id: IdPrompt) => DEFINICIONES.find((d) => d.id === id)!;

// ---------------------------------------------------------------- template engine

const HUECO = '\u0000';
const BLOQUE = /\{\{#(si|no) ([a-z_]+)\}\}((?:(?!\{\{#(?:si|no) )[\s\S])*?)\{\{\/\1\}\}/g;

export type Valores = Record<string, string | boolean>;

const verdadero = (v: string | boolean | undefined) => (typeof v === 'string' ? v.trim() !== '' : Boolean(v));

export function renderizar(plantilla: string, valores: Valores): string {
  let texto = plantilla.replace(/\r\n/g, '\n');
  // Innermost blocks first, so nested blocks work.
  for (let anterior = ''; anterior !== texto; ) {
    anterior = texto;
    texto = texto.replace(BLOQUE, (_, tipo: string, nombre: string, dentro: string) =>
      verdadero(valores[nombre]) === (tipo === 'si') ? dentro : HUECO,
    );
  }
  texto = texto.replace(/\{\{([a-z_]+)\}\}/g, (_, nombre: string) => {
    const v = valores[nombre];
    return typeof v === 'string' && v !== '' ? v : HUECO;
  });
  return texto
    .split('\n')
    .filter((linea) => !(linea.includes(HUECO) && linea.replaceAll(HUECO, '').trim() === ''))
    .map((linea) => linea.replaceAll(HUECO, '').replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Problems that would make a template misbehave; empty when it is fine. */
export function validarPlantilla(id: IdPrompt, texto: string): string[] {
  const errores: string[] = [];
  if (!texto.trim()) return ['La instrucción está vacía.'];
  if (texto.length > 20000) errores.push('Es demasiado larga (máximo 20 000 caracteres).');
  const permitidas = new Set(definicion(id).variables.map((v) => v.nombre));
  const usadas = new Set<string>();
  // Exactly the forms the renderer understands; anything else would be sent to the AI as is.
  for (const [entera, dentro] of texto.matchAll(/\{\{([^}]*)\}\}/g)) {
    if (/^\/(si|no)$/.test(dentro)) continue;
    const bloque = /^#(si|no) ([a-z_]+)$/.exec(dentro);
    const nombre = bloque ? bloque[2] : /^[a-z_]+$/.test(dentro) ? dentro : null;
    if (!nombre) {
      errores.push(`${entera} no se entiende: usa {{variable}}, {{#si variable}}…{{/si}} o {{#no variable}}…{{/no}}, sin espacios extra.`);
      continue;
    }
    if (!permitidas.has(nombre)) errores.push(`{{${nombre}}} no existe en esta instrucción.`);
    usadas.add(nombre);
  }
  for (const tipo of ['si', 'no']) {
    const abre = texto.match(new RegExp(`\\{\\{#${tipo} `, 'g'))?.length ?? 0;
    const cierra = texto.match(new RegExp(`\\{\\{/${tipo}\\}\\}`, 'g'))?.length ?? 0;
    if (abre !== cierra) errores.push(`Hay ${abre} {{#${tipo} …}} y ${cierra} {{/${tipo}}}: deben ir en parejas.`);
  }
  if (id === 'redibujo_creativo' && !usadas.has('pedido')) errores.push('El modo creativo debe incluir {{pedido}}: son los cambios del cliente.');
  return [...new Set(errores)];
}

// ---------------------------------------------------------------- storage

interface VersionGuardada {
  n: number;
  texto: string;
  fecha: number;
  por: string;
  nota: string;
}

/** Versions kept per instruction (the published one is never removed). */
const MAX_VERSIONES = 60;

/** Published text per instruction, from the tables prompt_versiones and prompt_publicado. */
async function publicadas(): Promise<Map<string, { n: number; texto: string }>> {
  const filas = await (await bd()).consulta<{ prompt: string; n: number; texto: string }>(
    'select p.prompt, p.n, v.texto from prompt_publicado p join prompt_versiones v on v.prompt = p.prompt and v.n = p.n',
  );
  return new Map(filas.map((f) => [f.prompt, { n: f.n, texto: f.texto }]));
}

/** Texts in use now: the published version of each, or the built-in default. */
export async function textosPublicados(): Promise<Record<IdPrompt, string>> {
  const mapa = await publicadas();
  const salida = {} as Record<IdPrompt, string>;
  for (const d of DEFINICIONES) salida[d.id] = mapa.get(d.id)?.texto ?? d.porDefecto;
  return salida;
}

/** Everything the panel shows: definitions, published text and history (newest first). */
export async function estadoPrompts() {
  const mapa = await publicadas();
  const versiones = await (await bd()).consulta<VersionGuardada & { prompt: string }>(
    'select prompt, n, texto, fecha, por, nota from prompt_versiones order by n desc',
  );
  return DEFINICIONES.map((d) => ({
    id: d.id,
    titulo: d.titulo,
    descripcion: d.descripcion,
    destino: d.destino,
    variables: d.variables,
    porDefecto: d.porDefecto,
    publicada: mapa.get(d.id)?.n ?? 0,
    texto: mapa.get(d.id)?.texto ?? d.porDefecto,
    versiones: versiones.filter((v) => v.prompt === d.id).map(({ n, texto, fecha, por, nota }) => ({ n, texto, fecha, por, nota })),
  }));
}

/** Saves a new version and publishes it at once. */
export async function publicarPrompt(id: IdPrompt, texto: string, nota: string, por: string): Promise<number> {
  const n = await (await bd()).transaccion(async (tx) => {
    // Locks this instruction's row so two saves get consecutive numbers.
    await tx.consulta('insert into prompt_publicado (prompt, n) values ($1, 0) on conflict do nothing', [id]);
    await tx.consulta('select n from prompt_publicado where prompt = $1 for update', [id]);
    const [{ siguiente }] = await tx.consulta<{ siguiente: number }>('select coalesce(max(n), 0) + 1 as siguiente from prompt_versiones where prompt = $1', [id]);
    await tx.consulta('insert into prompt_versiones (prompt, n, texto, fecha, por, nota) values ($1, $2, $3, $4, $5, $6)', [
      id,
      siguiente,
      texto,
      Date.now(),
      por,
      nota.slice(0, 200),
    ]);
    await tx.consulta('update prompt_publicado set n = $2 where prompt = $1', [id, siguiente]);
    // Old versions go, but never the one that is published.
    await tx.consulta('delete from prompt_versiones where prompt = $1 and n <= $2 and n <> $3', [id, siguiente - MAX_VERSIONES, siguiente]);
    return Number(siguiente);
  });
  await registrarCambio(por, 'Publicó una instrucción', `${definicion(id).titulo}: versión ${n}${nota ? ` — ${nota}` : ''}`);
  return n;
}

/** Publishes an older version again (0 = the built-in default), as a new version. */
export async function restaurarPrompt(id: IdPrompt, version: number, por: string): Promise<number> {
  const texto =
    version === 0
      ? definicion(id).porDefecto
      : (await (await bd()).consulta<{ texto: string }>('select texto from prompt_versiones where prompt = $1 and n = $2', [id, version]))[0]?.texto;
  if (texto === undefined) throw new Error('Esa versión ya no existe.');
  return publicarPrompt(id, texto, version === 0 ? 'Restaurada la original' : `Restaurada la versión ${version}`, por);
}

// ---------------------------------------------------------------- redraw instruction

/** The analysis fields the redraw needs, read defensively: it comes from the browser. */
export interface AnalisisParaRedibujo {
  resumen: string;
  simetrico: boolean;
  es_foto: boolean;
  superficie: string;
  elementos: { nombre: string; posicion: string; descripcion: string; es_foto_real: boolean }[];
  textos: { texto: string; forma: string; estilo: string; color: string }[];
  paleta: { hex: string; nombre: string }[];
  degradados: { elemento: string; tono_claro: string; tono_oscuro: string }[];
}

const cadena = (v: unknown, max = 600) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const lista = (v: unknown, max = 60): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').slice(0, max) : [];

export function leerAnalisis(entrada: unknown): AnalisisParaRedibujo | null {
  if (!entrada || typeof entrada !== 'object') return null;
  const a = entrada as Record<string, any>;
  const captura = a.captura && typeof a.captura === 'object' ? a.captura : {};
  return {
    resumen: cadena(a.resumen),
    simetrico: captura.simetrico === true,
    es_foto: captura.es_foto === true,
    superficie: cadena(captura.superficie, 20),
    elementos: lista(a.elementos).map((e) => ({
      nombre: cadena(e.nombre, 120),
      posicion: cadena(e.posicion, 120),
      descripcion: cadena(e.descripcion),
      es_foto_real: e.es_foto_real === true,
    })),
    textos: lista(a.textos).map((t) => ({ texto: cadena(t.texto, 300), forma: cadena(t.forma, 30), estilo: cadena(t.estilo, 200), color: cadena(t.color, 30) })),
    paleta: lista(a.paleta, 30).map((p) => ({ hex: cadena(p.hex, 20), nombre: cadena(p.nombre, 80) })),
    degradados: lista(a.degradados, 30).map((d) => ({ elemento: cadena(d.elemento, 120), tono_claro: cadena(d.tono_claro, 20), tono_oscuro: cadena(d.tono_oscuro, 20) })),
  };
}

const FORMA_TEXTO: Record<string, string> = {
  recta: 'straight',
  arco_superior: 'curved along an upper arc',
  arco_inferior: 'curved along a lower arc',
  circular: 'set on a circle',
  ondulada: 'wavy',
  vertical: 'vertical',
  inclinada: 'slanted',
};

const SUPERFICIE: Record<string, string> = {
  plana: ' on a flat surface (wall, sign, paper or glass)',
  tela: ' printed or embroidered on fabric',
  curva: ' on a curved object',
  digital: '',
};

export interface OpcionesRedibujo {
  fondo: 'blanco' | 'transparente';
  pedido: string;
  creativo: boolean;
  enderezada: boolean;
}

/** Which template a request uses: creative only when the customer wrote changes. */
export const plantillaDe = (o: OpcionesRedibujo): IdPrompt => (o.creativo && o.pedido.trim() ? 'redibujo_creativo' : 'redibujo_fiel');

/**
 * The redraw instruction for this analysis and these options. `textos` are the
 * templates to use (published ones, or drafts being tested in the panel).
 */
export function construirPromptRedibujo(a: AnalisisParaRedibujo, o: OpcionesRedibujo, textos: Record<IdPrompt, string>): string {
  const foto = a.es_foto
    ? renderizar(textos.foto, {
        superficie: SUPERFICIE[a.superficie] ?? '',
        enderezada: o.enderezada,
        tela: a.superficie === 'tela',
        curva: a.superficie === 'curva',
      })
    : '';
  const valores: Valores = {
    foto,
    resumen: a.resumen,
    elementos: a.elementos.map((e) => `- ${e.nombre}${e.posicion ? ` (${e.posicion})` : ''}: ${e.descripcion}`).join('\n'),
    partes_foto: a.elementos.filter((e) => e.es_foto_real).map((e) => e.nombre).join(', '),
    textos: a.textos.map((t) => `- "${t.texto}" — ${FORMA_TEXTO[t.forma] ?? t.forma}, ${t.estilo}${t.color ? `, color ${t.color}` : ''}`).join('\n'),
    colores: a.paleta.map((p) => `${p.hex} (${p.nombre})`).join(', '),
    degradados: a.degradados.map((d) => `- ${d.elemento}: ${d.tono_claro} and ${d.tono_oscuro}`).join('\n'),
    pedido: o.pedido.trim().slice(0, 1000),
    simetrico: a.simetrico,
    transparente: o.fondo === 'transparente',
  };
  return renderizar(textos[plantillaDe(o)], valores);
}

/** Sample analysis for previews when the panel has no real image yet. */
export const ANALISIS_EJEMPLO: AnalisisParaRedibujo = {
  resumen: 'Escudo de un club deportivo con un sol naciente sobre un balón y una cinta con el nombre.',
  simetrico: true,
  es_foto: true,
  superficie: 'tela',
  elementos: [
    { nombre: 'escudo', posicion: 'centro', descripcion: 'escudo de punta redondeada con borde doble', es_foto_real: false },
    { nombre: 'sol', posicion: 'arriba centro', descripcion: 'medio sol con 9 rayos rectos', es_foto_real: false },
    { nombre: 'balón', posicion: 'centro del escudo', descripcion: 'balón de fútbol con volumen realista', es_foto_real: true },
  ],
  textos: [
    { texto: 'CLUB AURORA', forma: 'arco_superior', estilo: 'sans serif gruesa, mayúsculas', color: '#1D3A8A' },
    { texto: '1987', forma: 'recta', estilo: 'serif condensada', color: '#FFFFFF' },
  ],
  paleta: [
    { hex: '#1D3A8A', nombre: 'azul marino' },
    { hex: '#F2B705', nombre: 'amarillo sol' },
    { hex: '#FFFFFF', nombre: 'blanco' },
  ],
  degradados: [{ elemento: 'balón', tono_claro: '#FFFFFF', tono_oscuro: '#C9C9C9' }],
};
