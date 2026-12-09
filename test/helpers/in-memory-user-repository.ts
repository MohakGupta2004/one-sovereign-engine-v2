import type { User } from '../../src/generated/prisma/client';
import type { UserRepository } from '../../src/modules/auth/user.repository';

export class InMemoryUserRepository implements UserRepository {
  private users: User[] = [];
  private nextId = 1;

  async findByEmail(email: string) {
    for (const user of this.users) {
      if (user.email === email) return user;
    }
    return null;
  }

  async findById(id: string) {
    for (const user of this.users) {
      if (user.id === id) return user;
    }
    return null;
  }

  async create(email: string, passwordHash: string) {
    const now = new Date();
    const user: User = {
      id: `user-${this.nextId}`,
      email,
      emailVerified: null,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    };
    this.nextId++;
    this.users.push(user);
    return user;
  }

  async updatePassword(id: string, passwordHash: string) {
    const user = await this.findById(id);
    if (!user) throw new Error(`no user ${id}`);
    user.password = passwordHash;
    user.updatedAt = new Date();
    return user;
  }
}
