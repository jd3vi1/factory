/** Something a person asked for that cannot be done as things stand. Shown as it is, in the terminal and on the board. */
export class Refused extends Error {
  /** What the board's server answers with. */
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}
