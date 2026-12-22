export interface CanvasAPI {
  setData(
    graph: unknown,
    options?: {
      changes?: boolean;
      fitChanges?: boolean;
      anchor?: string;
      replay?: {
        added?: Set<string>;
        gone?: Set<string>;
        partial?: boolean;
        previous?: unknown;
      };
    },
  ): number;
  fit(): void;
  clear(): void;
  select(id: string): void;
  focus(id: string): boolean;
  exportImage(format: string): Promise<{ data: string }>;
}
export default function Diagram(props: {
  opts: Record<string, unknown>;
  onReady: (api: CanvasAPI) => void;
}): React.ReactElement;

export const EC: Record<string, string>,
  DASH: Record<string, string>,
  ENV: Record<string, string>,
  SEVC: Record<string, string>,
  ARROW: Set<string>;
