export interface RenderResult {
  pageCount: number;
  rendererName: string;
  rendererVersion: string;
}

export const DOCUMENT_RENDERER = Symbol('DOCUMENT_RENDERER');

export interface DocumentRenderer {
  render(path: string): Promise<RenderResult>;
}
