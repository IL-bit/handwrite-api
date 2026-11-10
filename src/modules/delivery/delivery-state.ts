import type {
  DeliveryProposalStatus,
  DeliveryStatus,
} from '../../generated/prisma/enums.js';

const DELIVERY_TRANSITIONS: Record<DeliveryStatus, DeliveryStatus[]> = {
  SCHEDULING: ['SCHEDULED', 'CANCELLED'],
  SCHEDULED: ['SCHEDULING', 'HANDED_OVER', 'CANCELLED'],
  HANDED_OVER: ['CONFIRMED'],
  CONFIRMED: [],
  CANCELLED: [],
};

const PROPOSAL_TRANSITIONS: Record<
  DeliveryProposalStatus,
  DeliveryProposalStatus[]
> = {
  PROPOSED: ['ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED'],
  ACCEPTED: ['CANCELLED'],
  DECLINED: [],
  EXPIRED: [],
  CANCELLED: [],
};

export function canTransitionDelivery(
  from: DeliveryStatus,
  to: DeliveryStatus,
): boolean {
  return from === to || DELIVERY_TRANSITIONS[from].includes(to);
}

export function canTransitionProposal(
  from: DeliveryProposalStatus,
  to: DeliveryProposalStatus,
): boolean {
  return from === to || PROPOSAL_TRANSITIONS[from].includes(to);
}
