import { saludo } from './def';

declare const Habbui: any;
Habbui.modules.register({
  id: 'clasico',
  name: 'Clásico',
  version: '0.1.0',
  setup(ctx: any) { ctx.log(saludo()); },
});
