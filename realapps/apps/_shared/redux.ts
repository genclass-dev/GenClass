// "@genclass/runtime/redux" of these apps: the enhancer where the app is wired, else one that changes nothing and tells
// the harness of the store's states.
import type { StoreEnhancer } from "redux";
import * as adapter from "@genclass/runtime/redux-adapter";
import { own, wired } from "./way";

const listen = (_rt: unknown, { name }: { name: string }): StoreEnhancer =>
  ((createStore: (...a: unknown[]) => { getState(): unknown; subscribe(fn: () => void): void }) =>
    (...args: unknown[]) => {
      const store = createStore(...args);
      let last = store.getState();
      own.add(name, store.getState);
      store.subscribe(() => {
        const now = store.getState();
        if (now === last) return;
        own.write(name, last, now);
        last = now;
      });
      return store;
    }) as unknown as StoreEnhancer;

export const genclassEnhancer = (wired ? adapter.genclassEnhancer : listen) as typeof adapter.genclassEnhancer;
