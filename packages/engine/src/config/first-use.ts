/**
 * Settings read on first use: an object whose values are read from the environment when any one of them is first read
 * or written, all at once, and are plain properties from then on. Importing the engine reads nothing: a test or an
 * entry sets its environment, then the first use reads it.
 */

/** Every key of `T`, so a settings object names all of its keys before any value is read. */
export type Keys<T> = Record<keyof T, true>;

/** `read()`'s object, read when one of `keys` is first used and held from then on (a write before that reads first). */
export function readOnFirstUse<T extends object>(read: () => T, keys: Keys<T>): T {
  const held = {} as T;
  const names = Object.keys(keys) as (keyof T)[];
  const settle = () => {
    const values = read();
    for (const name of names)
      Object.defineProperty(held, name, {
        value: values[name],
        writable: true,
        enumerable: true,
        configurable: true,
      });
  };
  for (const name of names)
    Object.defineProperty(held, name, {
      enumerable: true,
      configurable: true,
      get: () => {
        settle();
        return held[name];
      },
      set: (value: T[keyof T]) => {
        settle();
        held[name] = value;
      },
    });
  return held;
}
