/** Browser module-loader globals and React's CommonJS require in the DSH client. */

declare function require(id: string): any;

interface Window {
  __ModuleLoader__: {
    load(definition: { id: string; factory(require: (id: string) => any): unknown }): void;
  };
}
