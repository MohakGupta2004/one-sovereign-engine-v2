export async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password);
}

export async function checkPassword(password: string, hash: string): Promise<boolean> {
  return Bun.password.verify(password, hash);
}
