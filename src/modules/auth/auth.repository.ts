import type { Borrower, Broker, PrismaClient } from '../../generated/prisma/client';

export type NewBroker = {
  username: string;
  passwordHash: string;
};

export type NewBorrower = {
  username: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  passwordHash: string;
};

export type AuthRepository = {
  findBrokerByUsername(username: string): Promise<Broker | null>;
  findBrokerById(brokerId: string): Promise<Broker | null>;
  countBrokers(): Promise<number>;
  createBroker(data: NewBroker): Promise<Broker>;
  updateBrokerPassword(brokerId: string, passwordHash: string): Promise<Broker>;
  createBorrower(data: NewBorrower): Promise<Borrower>;
  findBorrowerById(borrowerId: string): Promise<Borrower | null>;
  findBorrowerByEmail(email: string): Promise<Borrower | null>;
  findBorrowerByPhone(phone: string): Promise<Borrower | null>;
  findBorrowerByUsername(username: string): Promise<Borrower | null>;
};

export class PrismaAuthRepository implements AuthRepository {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  findBrokerByUsername(username: string) {
    return this.prisma.broker.findUnique({ where: { username } });
  }

  findBrokerById(brokerId: string) {
    return this.prisma.broker.findUnique({ where: { brokerId } });
  }

  countBrokers() {
    return this.prisma.broker.count();
  }

  createBroker(data: NewBroker) {
    return this.prisma.broker.create({ data });
  }

  updateBrokerPassword(brokerId: string, passwordHash: string) {
    return this.prisma.broker.update({ where: { brokerId }, data: { passwordHash } });
  }

  createBorrower(data: NewBorrower) {
    return this.prisma.borrower.create({ data });
  }

  findBorrowerById(borrowerId: string) {
    return this.prisma.borrower.findUnique({ where: { borrowerId } });
  }

  findBorrowerByEmail(email: string) {
    return this.prisma.borrower.findUnique({ where: { email } });
  }

  findBorrowerByPhone(phone: string) {
    return this.prisma.borrower.findUnique({ where: { phone } });
  }

  findBorrowerByUsername(username: string) {
    return this.prisma.borrower.findUnique({ where: { username } });
  }
}
