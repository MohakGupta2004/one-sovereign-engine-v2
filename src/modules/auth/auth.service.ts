import type { Config } from '../../config';
import { AppError } from '../../errors/app-error';
import type { Borrower } from '../../generated/prisma/client';
import { notificationEmailOf } from '../borrower/notification-email';
import type { AuthRepository } from './auth.repository';
import type { BorrowerLoginData, RegisterBorrowerData } from './auth.schemas';
import { checkPassword, hashPassword } from './password';
import { normalizePhone } from './phone';
import { signToken } from './token';

export type PublicBorrower = {
  borrowerId: string;
  username: string;
  firstName: string;
  lastName: string;
  // The login email. Our emails go to notificationEmail.
  email: string;
  notificationEmail: string;
  phone: string;
  createdAt: Date;
};

export function toPublicBorrower(borrower: Borrower): PublicBorrower {
  return {
    borrowerId: borrower.borrowerId,
    username: borrower.username,
    firstName: borrower.firstName,
    lastName: borrower.lastName,
    email: borrower.email,
    notificationEmail: notificationEmailOf(borrower),
    phone: borrower.phone,
    createdAt: borrower.createdAt,
  };
}

export class AuthService {
  private repository: AuthRepository;
  private config: Config;

  constructor(repository: AuthRepository, config: Config) {
    this.repository = repository;
    this.config = config;
  }

  async ensureBroker() {
    const count = await this.repository.countBrokers();
    if (count > 0) return;
    const passwordHash = await hashPassword(this.config.BROKER_DEFAULT_PASSWORD);
    await this.repository.createBroker({
      username: this.config.BROKER_USERNAME,
      passwordHash,
    });
  }

  async brokerLogin(username: string, password: string) {
    const broker = await this.repository.findBrokerByUsername(username);
    if (!broker) {
      throw new AppError(401, 'invalid_credentials', 'Wrong username or password.');
    }
    const ok = await checkPassword(password, broker.passwordHash);
    if (!ok) {
      throw new AppError(401, 'invalid_credentials', 'Wrong username or password.');
    }
    const token = signToken(this.config.JWT_SECRET, {
      sub: broker.brokerId,
      role: 'broker',
    });
    return { token };
  }

  async getBroker(brokerId: string) {
    const broker = await this.repository.findBrokerById(brokerId);
    if (!broker) {
      throw new AppError(401, 'unauthorized', 'Sign in to continue.');
    }
    return { brokerId: broker.brokerId, username: broker.username };
  }

  async changeBrokerPassword(brokerId: string, currentPassword: string, newPassword: string) {
    const broker = await this.repository.findBrokerById(brokerId);
    if (!broker) {
      throw new AppError(401, 'invalid_credentials', 'Wrong password.');
    }
    const ok = await checkPassword(currentPassword, broker.passwordHash);
    if (!ok) {
      throw new AppError(401, 'invalid_credentials', 'Wrong password.');
    }
    const passwordHash = await hashPassword(newPassword);
    await this.repository.updateBrokerPassword(brokerId, passwordHash);
  }

  async registerBorrower(input: RegisterBorrowerData) {
    const username = input.username.trim().toLowerCase();
    const email = input.email.trim().toLowerCase();
    const phone = normalizePhone(input.phone);
    if (!phone) throw new AppError(400, 'invalid_phone', 'Enter a valid phone number.');

    const byEmail = await this.repository.findBorrowerByEmail(email);
    if (byEmail) throw new AppError(409, 'email_taken', 'This email is already registered.');

    const byUsername = await this.repository.findBorrowerByUsername(username);
    if (byUsername) {
      throw new AppError(409, 'username_taken', 'This username is already taken.');
    }

    const byPhone = await this.repository.findBorrowerByPhone(phone);
    if (byPhone) throw new AppError(409, 'phone_taken', 'This phone number is already registered.');

    const passwordHash = await hashPassword(input.password);
    const borrower = await this.repository.createBorrower({
      username,
      firstName: input.firstName,
      lastName: input.lastName,
      email,
      phone,
      passwordHash,
    });

    const token = signToken(this.config.JWT_SECRET, {
      sub: borrower.borrowerId,
      role: 'borrower',
    });
    return { token, borrower: toPublicBorrower(borrower) };
  }

  async borrowerLogin(input: BorrowerLoginData) {
    const identifier = input.identifier.trim();
    let borrower: Borrower | null;
    if (identifier.includes('@')) {
      borrower = await this.repository.findBorrowerByEmail(identifier.toLowerCase());
    } else {
      const phone = normalizePhone(identifier);
      borrower = phone ? await this.repository.findBorrowerByPhone(phone) : null;
    }

    if (!borrower) {
      throw new AppError(401, 'invalid_credentials', 'Wrong email/phone or password.');
    }
    const ok = await checkPassword(input.password, borrower.passwordHash);
    if (!ok) {
      throw new AppError(401, 'invalid_credentials', 'Wrong email/phone or password.');
    }

    const token = signToken(this.config.JWT_SECRET, {
      sub: borrower.borrowerId,
      role: 'borrower',
    });
    return { token, borrower: toPublicBorrower(borrower) };
  }

  async getBorrower(borrowerId: string) {
    const borrower = await this.repository.findBorrowerById(borrowerId);
    if (!borrower) {
      throw new AppError(401, 'unauthorized', 'Sign in to continue.');
    }
    return toPublicBorrower(borrower);
  }
}
