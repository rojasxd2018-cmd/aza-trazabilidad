import { Router, type NextFunction, type Request, type Response } from 'express';

/**
 * Express 4 no captura los errores de handlers async: una promesa rechazada dejaria la
 * peticion colgada. `envolver` reenvia el error al manejador de errores de la app.
 */
export const envolver =
  (fn: (req: Request, res: Response, next: NextFunction) => unknown) => (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = fn(req, res, next) as any;
      if (out && typeof out.catch === 'function') out.catch(next);
    } catch (e) {
      next(e);
    }
  };

/** Router cuyos handlers y middlewares pueden ser async. */
export function asyncRouter(): Router {
  const r = Router();
  for (const metodo of ['get', 'post', 'put', 'patch', 'delete'] as const) {
    const original = (r as any)[metodo].bind(r);
    (r as any)[metodo] = (ruta: any, ...handlers: any[]) =>
      original(ruta, ...handlers.map((h) => (typeof h === 'function' ? envolver(h) : h)));
  }
  return r;
}
