// The demo's texts, picked like the main site does (?lang, localStorage habbui:lang, the browser's languages)
export const T = {
  es: {
    'meta.title': 'Habbui · demo: una sala de Habbo en el navegador',
    'nav.back': 'Volver a Habbui',
    title: 'Demo',
    lead: 'Una sala de Habbo de verdad, pintada por el motor del cliente en tu navegador. Haz clic en el suelo y .Denio irá andando; encima, Habbui marca cada objeto y registra los paquetes.',
    hint: 'Haz clic en una baldosa para andar.',
    'room.label': 'Sala de Habbo',
    'loading.title': 'Cargando la sala…',
    'loading.engine': 'Descargando el motor de sala (WebAssembly)…',
    'loading.data': 'Leyendo los datos del hotel…',
    'loading.libs': 'Cargando furnis y ropa de images.habbo.com…',
    'loading.failed': 'No se pudo cargar la sala',
    'loading.retry': 'Reintentar',
    'loading.nowasm': 'Tu navegador no ejecuta WebAssembly.',
    'logger.filter': 'Filtrar por header, nombre o texto',
    'logger.copy': 'Copiar',
    'logger.clear': 'Limpiar',
    'logger.pause': 'Pausa',
    'logger.count': '{n} paquetes',
    'logger.waiting': 'Haz clic en el suelo: aquí saldrán los paquetes.',
    'logger.nomatch': 'Ningún paquete coincide con el filtro.',
    'logger.note': 'Headers del cliente HTML5 (build 114). MoveAvatar ({h}) es un header de ejemplo.',
    'logger.copied': 'Copiado al portapapeles',
    'logger.exact': 'Estructura leída por el cliente',
    'me.label': 'Usa tu avatar',
    'me.placeholder': 'Tu nombre en Habbo',
    'me.go': 'Cambiar',
    'me.reset': 'Volver a .Denio',
    'me.loading': 'Buscando a {name} en habbo.{hotel}…',
    'me.notfound': 'No encuentro a {name} en habbo.{hotel}.',
    'me.private': 'El perfil de {name} no es público.',
    'me.error': 'No se pudo preguntar a habbo.{hotel} ({e}).',
    'me.done': 'Ahora eres {name}. Su ropa llega de images.habbo.com.',
    'footer.engine': 'La sala la pinta braindance, el motor del cliente de Habbo compilado a WebAssembly. Los datos del hotel van congelados en esta página; furnis y ropa llegan de images.habbo.com.',
    'footer.disclaimer': 'Proyecto independiente, sin relación con Sulake ni con Habbo. Los gráficos de la sala son de Habbo y de Sulake.',
  },
  en: {
    'meta.title': 'Habbui · demo: a Habbo room in your browser',
    'nav.back': 'Back to Habbui',
    title: 'Demo',
    lead: 'A real Habbo room, drawn in your browser by the client\'s own engine. Click the floor and .Denio walks there; on top, Habbui marks every object and logs the packets.',
    hint: 'Click a tile to walk.',
    'room.label': 'Habbo room',
    'loading.title': 'Loading the room…',
    'loading.engine': 'Downloading the room engine (WebAssembly)…',
    'loading.data': 'Reading the hotel data…',
    'loading.libs': 'Loading furni and clothes from images.habbo.com…',
    'loading.failed': 'The room could not be loaded',
    'loading.retry': 'Try again',
    'loading.nowasm': 'Your browser does not run WebAssembly.',
    'logger.filter': 'Filter by header, name or text',
    'logger.copy': 'Copy',
    'logger.clear': 'Clear',
    'logger.pause': 'Pause',
    'logger.count': '{n} packets',
    'logger.waiting': 'Click the floor: the packets show up here.',
    'logger.nomatch': 'No packet matches the filter.',
    'logger.note': 'HTML5 client headers (build 114). MoveAvatar ({h}) is an example header.',
    'logger.copied': 'Copied to the clipboard',
    'logger.exact': 'Structure read by the client',
    'me.label': 'Use your avatar',
    'me.placeholder': 'Your Habbo name',
    'me.go': 'Switch',
    'me.reset': 'Back to .Denio',
    'me.loading': 'Looking for {name} on habbo.{hotel}…',
    'me.notfound': 'Can\'t find {name} on habbo.{hotel}.',
    'me.private': '{name}\'s profile is not public.',
    'me.error': 'Could not ask habbo.{hotel} ({e}).',
    'me.done': 'You are {name} now. The clothes come from images.habbo.com.',
    'footer.engine': 'The room is drawn by braindance, the Habbo client\'s engine compiled to WebAssembly. The hotel data is frozen into this page; furni and clothes come from images.habbo.com.',
    'footer.disclaimer': 'Independent project, not affiliated with Sulake or Habbo. The room\'s graphics belong to Habbo and Sulake.',
  },
  pt: {
    'meta.title': 'Habbui · demo: um quarto do Habbo no navegador',
    'nav.back': 'Voltar ao Habbui',
    title: 'Demo',
    lead: 'Um quarto do Habbo de verdade, desenhado no seu navegador pelo motor do próprio cliente. Clique no chão e o .Denio anda até lá; por cima, o Habbui marca cada objeto e registra os pacotes.',
    hint: 'Clique num piso para andar.',
    'room.label': 'Quarto do Habbo',
    'loading.title': 'Carregando o quarto…',
    'loading.engine': 'Baixando o motor do quarto (WebAssembly)…',
    'loading.data': 'Lendo os dados do hotel…',
    'loading.libs': 'Carregando mobis e roupas de images.habbo.com…',
    'loading.failed': 'Não foi possível carregar o quarto',
    'loading.retry': 'Tentar de novo',
    'loading.nowasm': 'Seu navegador não executa WebAssembly.',
    'logger.filter': 'Filtrar por header, nome ou texto',
    'logger.copy': 'Copiar',
    'logger.clear': 'Limpar',
    'logger.pause': 'Pausa',
    'logger.count': '{n} pacotes',
    'logger.waiting': 'Clique no chão: os pacotes aparecem aqui.',
    'logger.nomatch': 'Nenhum pacote corresponde ao filtro.',
    'logger.note': 'Headers do cliente HTML5 (build 114). MoveAvatar ({h}) é um header de exemplo.',
    'logger.copied': 'Copiado para a área de transferência',
    'logger.exact': 'Estrutura lida pelo cliente',
    'me.label': 'Use o seu avatar',
    'me.placeholder': 'Seu nome no Habbo',
    'me.go': 'Trocar',
    'me.reset': 'Voltar ao .Denio',
    'me.loading': 'Procurando {name} em habbo.{hotel}…',
    'me.notfound': 'Não encontrei {name} em habbo.{hotel}.',
    'me.private': 'O perfil de {name} não é público.',
    'me.error': 'Não foi possível perguntar a habbo.{hotel} ({e}).',
    'me.done': 'Agora você é {name}. As roupas vêm de images.habbo.com.',
    'footer.engine': 'O quarto é desenhado pelo braindance, o motor do cliente do Habbo compilado para WebAssembly. Os dados do hotel vão congelados nesta página; mobis e roupas vêm de images.habbo.com.',
    'footer.disclaimer': 'Projeto independente, sem relação com a Sulake ou o Habbo. Os gráficos do quarto são do Habbo e da Sulake.',
  },
} as const;

export type Lang = keyof typeof T;
export type Key = keyof (typeof T)['es'];

export const pickLang = (): Lang => {
  const q = new URLSearchParams(location.search).get('lang');
  if (q && q in T) return q as Lang;
  try {
    const saved = localStorage.getItem('habbui:lang');
    if (saved && saved in T) return saved as Lang;
  } catch { /* sin almacenamiento */ }
  const nav = (navigator.languages || [navigator.language]).map((l) => l.slice(0, 2).toLowerCase());
  return (nav.find((l) => l in T) as Lang) || 'en';
};

let lang: Lang = pickLang();
const listeners: (() => void)[] = [];

export const t = (key: Key, vars: Record<string, string | number> = {}) =>
  (T[lang][key] as string).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

export const getLang = () => lang;
export const onLang = (f: () => void) => { listeners.push(f); return () => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); }; };

/** Changes the language of everything mounted (listeners repaint their texts). */
export function setLang(next: Lang) {
  if (!(next in T)) return;
  lang = next;
  listeners.forEach((f) => f());
}
