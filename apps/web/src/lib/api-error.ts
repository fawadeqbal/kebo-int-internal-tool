/** What the API answered when it refused or failed: its status, its words, and each field's problems (see lib/api.ts). */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body: {
      error?: string;
      code?: string;
      fieldErrors?: Record<string, string[] | undefined>;
      matches?: { id: string; label: string; detail?: string }[];
      choices?: string[];
    } = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
  get code() {
    return this.body.code;
  }
}
