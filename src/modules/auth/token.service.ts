import jwt, { type SignOptions } from 'jsonwebtoken';

const TOKEN_LIFETIME: SignOptions['expiresIn'] = '3d';

export class TokenService {
  private secret: string;

  constructor(secret: string) {
    this.secret = secret;
  }

  create(userId: string) {
    return jwt.sign({ userId }, this.secret, { expiresIn: TOKEN_LIFETIME });
  }

  // Returns null for a bad, expired or foreign token.
  getUserId(token: string): string | null {
    try {
      const payload = jwt.verify(token, this.secret);
      if (typeof payload === 'string') return null;
      if (typeof payload.userId !== 'string') return null;
      return payload.userId;
    } catch {
      return null;
    }
  }
}
