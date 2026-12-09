import { AppError } from '../../errors/app-error';
import type { User } from '../../generated/prisma/client';
import type { TokenService } from './token.service';
import type { UserRepository } from './user.repository';

export type PublicUser = { id: string; email: string; emailVerified: Date | null };

export type AuthResult = { token: string; user: PublicUser };

// Same error for "no such user" and "wrong password", so callers can't probe which emails exist.
function invalidCredentials() {
  return new AppError(401, 'invalid_credentials', 'Email or password is wrong.');
}

function toPublicUser(user: User): PublicUser {
  return { id: user.id, email: user.email, emailVerified: user.emailVerified };
}

export class AuthService {
  private users: UserRepository;
  private tokens: TokenService;

  constructor(users: UserRepository, tokens: TokenService) {
    this.users = users;
    this.tokens = tokens;
  }

  async register(email: string, password: string): Promise<AuthResult> {
    const existing = await this.users.findByEmail(email);
    if (existing) {
      throw new AppError(409, 'email_taken', 'An account with this email already exists.');
    }

    const passwordHash = await Bun.password.hash(password);
    const user = await this.users.create(email, passwordHash);
    return { token: this.tokens.create(user.id), user: toPublicUser(user) };
  }

  async login(email: string, password: string): Promise<AuthResult> {
    const user = await this.users.findByEmail(email);
    if (!user) throw invalidCredentials();

    const matches = await Bun.password.verify(password, user.password);
    if (!matches) throw invalidCredentials();

    return { token: this.tokens.create(user.id), user: toPublicUser(user) };
  }

  async changePassword(userId: string, password: string, newPassword: string): Promise<AuthResult> {
    const user = await this.users.findById(userId);
    if (!user) throw invalidCredentials();

    const matches = await Bun.password.verify(password, user.password);
    if (!matches) throw invalidCredentials();

    const passwordHash = await Bun.password.hash(newPassword);
    const updated = await this.users.updatePassword(user.id, passwordHash);
    return { token: this.tokens.create(updated.id), user: toPublicUser(updated) };
  }
}
