export class Mailer {
  readonly outbox: string[] = [];

  async send(email: string): Promise<void> {
    this.outbox.push(email);
  }
}

export async function signup(email: string, registered: Set<string>, mailer: Mailer): Promise<boolean> {
  if (registered.has(email)) return false;
  registered.add(email);
  await mailer.send(email);
  return true;
}
