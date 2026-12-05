declare module "hbs" {
  const hbs: {
    registerPartials(dir: string): void;
    registerHelper(name: string, fn: (...args: unknown[]) => unknown): void;
  };
  export default hbs;
}
