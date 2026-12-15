import { caseNotFound, propertyNotFound } from './extract.errors';
import type { ExtractRepository } from './extract.repository';
import type { CreatePropertyData, UpdatePropertyData } from './extract.schemas';
import type { PropertyRepository } from './property.repository';

export class PropertyService {
  private propertyRepository: PropertyRepository;
  private extractRepository: ExtractRepository;

  constructor(propertyRepository: PropertyRepository, extractRepository: ExtractRepository) {
    this.propertyRepository = propertyRepository;
    this.extractRepository = extractRepository;
  }

  async listProperties(caseId: string) {
    const caseRow = await this.extractRepository.findCase(caseId);
    if (!caseRow) throw caseNotFound();
    return this.propertyRepository.listByCase(caseId);
  }

  async getProperty(propertyId: string) {
    const row = await this.propertyRepository.find(propertyId);
    if (!row) throw propertyNotFound();
    return row;
  }

  async createProperty(body: CreatePropertyData) {
    const caseRow = await this.extractRepository.findCase(body.caseId);
    if (!caseRow) throw caseNotFound();
    return this.propertyRepository.create(body.caseId, {
      proposedAddress: body.proposedAddress,
      legalAddress: body.legalAddress,
      purchasePrice: null,
      depositGiven: null,
      appraisedValue: null,
    });
  }

  async updateProperty(propertyId: string, body: UpdatePropertyData) {
    const row = await this.propertyRepository.find(propertyId);
    if (!row) throw propertyNotFound();
    return this.propertyRepository.update(propertyId, body);
  }

  async deleteProperty(propertyId: string) {
    const row = await this.propertyRepository.find(propertyId);
    if (!row) throw propertyNotFound();
    await this.propertyRepository.delete(propertyId);
  }
}
