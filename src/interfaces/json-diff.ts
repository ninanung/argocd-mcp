export interface FieldChange {
  path: string;
  /** Undefined when the field does not exist on that side. */
  before: unknown;
  after: unknown;
}
