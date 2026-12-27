// "@genclass/runtime/zustand" of these apps: the middleware where the app is wired, else the app's own creator, inside
// Zustand's devtools middleware where the app has that on in production (`enabled: true`; it is off by default).
import type { StateCreator } from "zustand";
import { devtools as withDevtools } from "zustand/middleware";
import * as adapter from "@genclass/runtime/zustand-adapter";
import { devtools, own, wired } from "./way";

const listen =
  (_rt: unknown, name: string) =>
  <T>(creator: StateCreator<T>): StateCreator<T> => {
    const heard: StateCreator<T> = (set, get, api) => {
      own.add(name, () => api.getState() ?? initial);
      api.subscribe((now, before) => own.write(name, before, now));
      const initial = creator(set, get, api);
      return initial;
    };
    return devtools ? (withDevtools(heard as never, { name, enabled: true }) as unknown as StateCreator<T>) : heard;
  };

export const genclass = (wired ? adapter.genclass : listen) as typeof adapter.genclass;
