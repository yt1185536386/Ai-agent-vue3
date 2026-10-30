/** js-beautify 无官方类型包,按项目实际用法声明 */
declare module "js-beautify" {
  interface BeautifyOptions {
    indent_size?: number;
    wrap_line_length?: number;
    [key: string]: unknown;
  }
  export function js(source: string, opts?: BeautifyOptions): string;
  export function css(source: string, opts?: BeautifyOptions): string;
  export function html(source: string, opts?: BeautifyOptions): string;
}
