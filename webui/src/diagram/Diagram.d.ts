export interface CanvasAPI {
  setData(
    graph: unknown,
    options?: { changes?: boolean; fitChanges?: boolean; keep?: string },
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
