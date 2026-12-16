import { caseNotFound, propertyNotFound } from './extract.errors';
import type { ExtractRepository } from './extract.repository';
import type { CreatePropertyData, UpdatePropertyData } from './extract.schemas';
import { type PropertyRepository, type PropertyUpdate, VALUATION_TBC } from './property.repository';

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
      valuation: VALUATION_TBC,
    });
  }

  async updateProperty(propertyId: string, body: UpdatePropertyData) {
    const row = await this.propertyRepository.find(propertyId);
    if (!row) throw propertyNotFound();

    // Valuation is stored as text: the plain number, or TBC when it is not known yet.
    const data: PropertyUpdate = { ...body, valuation: undefined };
    if (body.valuation === null) {
      data.valuation = VALUATION_TBC;
    } else if (body.valuation !== undefined) {
      data.valuation = String(body.valuation);
    }
    return this.propertyRepository.update(propertyId, data);
  }

  async deleteProperty(propertyId: string) {
    const row = await this.propertyRepository.find(propertyId);
    if (!row) throw propertyNotFound();
    await this.propertyRepository.delete(propertyId);
  }
}
