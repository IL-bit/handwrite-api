import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { CAPACITY_ESTIMATOR } from './capacity-estimator.port.js';
import { DatabaseCapacityEstimator } from './database-capacity-estimator.service.js';
import { CapacityService } from './capacity.service.js';
import { PricingApplicationService } from './pricing-application.service.js';
import { PricingConfigurationService } from './pricing-configuration.service.js';
import { PricingService } from './pricing.service.js';
import { DrawingAssessmentService } from './drawing-assessment.service.js';
import { HandwritingCoefficientService } from './handwriting-coefficient.service.js';

@Module({
  imports: [DatabaseModule],
  providers: [
    PricingService,
    PricingApplicationService,
    PricingConfigurationService,
    DrawingAssessmentService,
    HandwritingCoefficientService,
    DatabaseCapacityEstimator,
    CapacityService,
    { provide: CAPACITY_ESTIMATOR, useExisting: DatabaseCapacityEstimator },
  ],
  exports: [
    PricingService,
    PricingApplicationService,
    PricingConfigurationService,
    DrawingAssessmentService,
    HandwritingCoefficientService,
    CapacityService,
    CAPACITY_ESTIMATOR,
  ],
})
export class PricingModule {}
