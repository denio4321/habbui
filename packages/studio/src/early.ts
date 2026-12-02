import { installEarlyCapture } from 'habbui/early';

// Solo en el cliente: la página del hotel aloja el login y hCaptcha, ahí no se toca ningún builtin.
if (location.pathname.startsWith('/client/')) installEarlyCapture();
