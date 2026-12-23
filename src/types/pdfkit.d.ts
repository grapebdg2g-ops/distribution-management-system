/** The part of pdfkit 0.21 this application uses (the package ships no types; no extra @types dependency is added). */
declare module "pdfkit" {
  interface Options {
    size?: string; layout?: "portrait" | "landscape"; margin?: number; bufferPages?: boolean; compress?: boolean;
    font?: string; info?: { Title?: string; Author?: string; CreationDate?: Date };
  }
  export default class PDFDocument extends NodeJS.EventEmitter {
    constructor(options?: Options);
    page: { width: number; height: number };
    font(src: string): this;
    registerFont(name: string, src: string): this;
    fontSize(size: number): this;
    fillColor(color: string): this;
    strokeColor(color: string): this;
    lineWidth(w: number): this;
    rect(x: number, y: number, w: number, h: number): this;
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    fill(color?: string): this;
    stroke(color?: string): this;
    text(text: string, x: number, y: number, options?: { lineBreak?: boolean }): this;
    widthOfString(text: string): number;
    addPage(): this;
    bufferedPageRange(): { start: number; count: number };
    switchToPage(n: number): this;
    end(): void;
    on(event: "data", fn: (chunk: Buffer) => void): this;
    on(event: "end", fn: () => void): this;
    on(event: "error", fn: (e: Error) => void): this;
  }
}
