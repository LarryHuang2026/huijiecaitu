'use strict';

class BusinessError extends Error {}
class RateLimitError extends BusinessError {}
class ServiceError extends Error {}

module.exports={BusinessError,RateLimitError,ServiceError};
