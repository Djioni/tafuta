import { Injectable, OnModuleInit } from '@nestjs/common';
import {
  Pinecone,
  Index,
  RecordMetadata,
} from '@pinecone-database/pinecone';
import { ConfigService } from '@nestjs/config';

// llama-text-embed-v2 rejects any request carrying more than 96 inputs.
const MAX_EMBED_INPUTS = 96;

@Injectable()
export class PineconeService implements OnModuleInit {
  private client: Pinecone;
  private index: Index;
  private embedModel: string;

  constructor(private config: ConfigService) {}

  async onModuleInit() {
    this.client = new Pinecone({
      apiKey: this.config.getOrThrow('PINECONE_API_KEY'),
    });
    this.index = this.client.index(
      this.config.getOrThrow('PINECONE_INDEX'),
    );
    this.embedModel = this.config.get('PINECONE_EMBED_MODEL') || 'llama-text-embed-v2';
  }

  getNamespace(tenantId: string): string {
    return `tenant_${tenantId}`;
  }

  // Search queries and catalog entries are embedded with different input types.
  // The model is asymmetric — embedding a query as a passage measurably worsens
  // relevance — so these two entry points must stay distinct.
  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.embed([text], 'query');
    return vector;
  }

  async embedPassages(texts: string[]): Promise<number[][]> {
    return this.embed(texts, 'passage');
  }

  private async embed(texts: string[], inputType: 'query' | 'passage'): Promise<number[][]> {
    const vectors: number[][] = [];

    for (let i = 0; i < texts.length; i += MAX_EMBED_INPUTS) {
      const chunk = texts.slice(i, i + MAX_EMBED_INPUTS);
      const response = await this.client.inference.embed(this.embedModel, chunk, {
        inputType,
        truncate: 'END',
      });

      for (const embedding of response.data) {
        const values = (embedding as { values?: number[] }).values;
        if (!values) {
          throw new Error(`Embedding model ${this.embedModel} returned no dense values`);
        }
        vectors.push(values);
      }
    }

    return vectors;
  }

  async upsert(
    tenantId: string,
    vectors: {
      id: string;
      values: number[];
      metadata: RecordMetadata;
    }[],
  ) {
    const ns = this.index.namespace(this.getNamespace(tenantId));
    await ns.upsert(vectors);
  }

  async query(
    tenantId: string,
    vector: number[],
    topK: number = 10,
    filter?: Record<string, unknown>,
  ) {
    const ns = this.index.namespace(this.getNamespace(tenantId));
    return ns.query({
      vector,
      topK,
      filter,
      includeMetadata: true,
    });
  }

  async deleteByIds(tenantId: string, ids: string[]) {
    const ns = this.index.namespace(this.getNamespace(tenantId));
    await ns.deleteMany(ids);
  }

  /**
   * A namespace that was never written to does not exist, and Pinecone answers
   * the delete with 404. That is the state we wanted, not a failure: Shopify
   * tenants search through Storefront MCP and index nothing here, so every
   * shop/redact hit this and aborted before a single merchant row was erased.
   */
  async deleteNamespace(tenantId: string) {
    const ns = this.index.namespace(this.getNamespace(tenantId));
    try {
      await ns.deleteAll();
    } catch (err) {
      if ((err as { name?: string })?.name === 'PineconeNotFoundError') {
        return;
      }
      throw err;
    }
  }
}
