import {
  canTransitionDelivery,
  canTransitionProposal,
} from './delivery-state.js';

describe('delivery state', () => {
  it('requires scheduling, handover and confirmation in order', () => {
    expect(canTransitionDelivery('SCHEDULING', 'SCHEDULED')).toBe(true);
    expect(canTransitionDelivery('SCHEDULED', 'HANDED_OVER')).toBe(true);
    expect(canTransitionDelivery('HANDED_OVER', 'CONFIRMED')).toBe(true);
    expect(canTransitionDelivery('SCHEDULING', 'CONFIRMED')).toBe(false);
    expect(canTransitionDelivery('CONFIRMED', 'SCHEDULING')).toBe(false);
  });

  it('makes proposal responses terminal except accepted cancellation', () => {
    expect(canTransitionProposal('PROPOSED', 'ACCEPTED')).toBe(true);
    expect(canTransitionProposal('PROPOSED', 'DECLINED')).toBe(true);
    expect(canTransitionProposal('ACCEPTED', 'CANCELLED')).toBe(true);
    expect(canTransitionProposal('DECLINED', 'ACCEPTED')).toBe(false);
  });
});
