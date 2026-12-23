export interface AgnosticismFinding {
  file: string;
  line: number;
  rule: string;
  match: string;
}

export function scanContent(
  filePath: string,
  content: string,
): AgnosticismFinding[];

export function scanRepository(
  rootDir?: string,
  targets?: string[],
): {
  filesScanned: number;
  findings: AgnosticismFinding[];
};
