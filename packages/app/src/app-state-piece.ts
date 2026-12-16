/**
 * A part of AppState kept in its own module. The part receives its host
 * here, before its own field initializers run, so an initializer can read
 * the host as it read AppState's fields when it was one of them.
 */
export class AppStatePiece<Host> {
  constructor(protected readonly app: Host) {}
}
