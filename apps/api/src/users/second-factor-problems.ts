import { HttpStatus } from '@nestjs/common';

import { ProblemException } from '../http/problem-details.filter.js';

export function secondFactorRequired(): ProblemException {
  return new ProblemException(HttpStatus.FORBIDDEN, {
    code: 'second_factor_required',
    detail: 'Enter a code from your authenticator app to continue.',
  });
}

export function secondFactorSetupRequired(): ProblemException {
  return new ProblemException(HttpStatus.FORBIDDEN, {
    code: 'second_factor_setup_required',
    detail: 'Staff accounts need a second factor. Set yours up to continue.',
  });
}
