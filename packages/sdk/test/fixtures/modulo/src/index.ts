import type { ModuleDefinition } from 'habbui/modules';
import { HDirection, HPacket } from 'habbui';
import { distancia, ETIQUETA } from './util';

export default {
  id: 'mi-modulo',
  name: 'Mi módulo',
  version: '1.2.3',
  network: ['api.example.com'],
  setup(ctx) {
    const aviso = 'señal ñ';
    ctx.log(aviso, ETIQUETA, distancia(3, 4), typeof HDirection, typeof HPacket);
  },
} satisfies ModuleDefinition;
