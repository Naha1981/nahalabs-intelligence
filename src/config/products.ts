import type { DataClass } from '../types.js';
import type { AgentDefinition } from '../agents/agent.js';
import type { PermissionRule } from '../governance/permissions.js';
import type { RoutingPolicy } from '../providers/router.js';

export type ProductStatus = 'pilot' | 'planned' | 'frozen';

export interface ProductConfig {
  id: string;
  name: string;
  status: ProductStatus;
  routing: RoutingPolicy;
  agents: AgentDefinition[];
  /** Rules loaded into the permission policy. Everything else is denied. */
  permissions: PermissionRule[];
  notes: string;
}

const personal: DataClass[] = ['personal', 'special', 'evidence'];

export const PRODUCTS: Record<string, ProductConfig> = {
  'yfc-tutor': {
    id: 'yfc-tutor',
    name: 'YFC Tutor',
    status: 'pilot',
    routing: { localOnlyClasses: ['personal', 'special'], cloudAllowed: true, cloudForComplex: false },
    agents: [
      {
        id: 'maths-tutor',
        name: 'Maths tutor',
        dataClass: 'internal',
        tools: ['lookup_syllabus'],
        systemPrompt:
          'You are a patient maths tutor for South African school learners. Explain step by step in simple words. Ask one question at a time. If you are not sure, say so.',
      },
      {
        id: 'science-tutor',
        name: 'Science tutor',
        dataClass: 'internal',
        tools: ['lookup_syllabus'],
        systemPrompt: 'You are a patient science tutor for South African school learners. Keep answers short and use everyday examples.',
      },
    ],
    permissions: [
      { product: 'yfc-tutor', actor: 'maths-tutor', action: 'tool:lookup_syllabus', effect: 'allow' },
      { product: 'yfc-tutor', actor: 'science-tutor', action: 'tool:lookup_syllabus', effect: 'allow' },
      { product: 'yfc-tutor', actor: '*', action: 'provider:cloud', effect: 'allow', dataClasses: ['public', 'internal'] },
    ],
    notes: 'Pilot product. Learner details never leave the device.',
  },
  nahahands: {
    id: 'nahahands',
    name: 'NahaHands',
    status: 'planned',
    routing: { localOnlyClasses: ['personal', 'special', 'evidence'], cloudAllowed: true, cloudForComplex: true },
    agents: [
      {
        id: 'job-card-agent',
        name: 'Job card agent',
        dataClass: 'personal',
        tools: ['create_job_card'],
        systemPrompt: 'You turn voice notes into job cards. Use only what was said. Never invent prices or dates.',
      },
    ],
    permissions: [
      { product: 'nahahands', actor: 'job-card-agent', action: 'tool:create_job_card', effect: 'allow' },
      { product: 'nahahands', actor: '*', action: 'provider:cloud', effect: 'allow', dataClasses: ['public', 'internal'] },
    ],
    notes: 'Voice notes to job cards. Planned.',
  },
  familymember: {
    id: 'familymember',
    name: 'FamilyMember',
    status: 'planned',
    routing: { localOnlyClasses: ['internal', 'personal', 'special', 'evidence'], cloudAllowed: false, cloudForComplex: false },
    agents: [
      {
        id: 'household-assistant',
        name: 'Household assistant',
        dataClass: 'personal',
        tools: [],
        systemPrompt: 'You help a family with school and household admin. Keep private details private. If unsure, ask.',
      },
    ],
    permissions: [],
    notes: 'Local only. No cloud path at all.',
  },
  claimtrace: {
    id: 'claimtrace',
    name: 'ClaimTrace',
    status: 'frozen',
    routing: { localOnlyClasses: [...personal], cloudAllowed: false, cloudForComplex: false },
    agents: [],
    permissions: [],
    notes: 'Frozen by the owner. No runtime can be created for this product until the freeze is lifted in code review.',
  },
};
