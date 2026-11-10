import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import {
  CAPACITY_ESTIMATOR,
  UnavailableCapacityEstimator,
} from './capacity-estimator.port.js';
import { PricingApplicationService } from './pricing-application.service.js';
import { PricingConfigurationService } from './pricing-configuration.service.js';
import { PricingService } from './pricing.service.js';
import { DrawingAssessmentService } from './drawing-assessment.service.js';

@Module({
  imports: [DatabaseModule],
  providers: [
    PricingService,
    PricingApplicationService,
    PricingConfigurationService,
    DrawingAssessmentService,
    { provide: CAPACITY_ESTIMATOR, useClass: UnavailableCapacityEstimator },
  ],
  exports: [
    PricingService,
    PricingApplicationService,
    PricingConfigurationService,
    DrawingAssessmentService,
    CAPACITY_ESTIMATOR,
  ],
})
export class PricingModule {}
