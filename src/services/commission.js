// Commission is calculated exclusively from the seller contract stored in MongoDB.
exports.calculateCommission = (grossAmount, configuredRate = 10) => {
  const gross = Number(grossAmount);
  const rawRate = Number(configuredRate);
  if (!Number.isFinite(gross) || gross < 0) throw new TypeError("Gross amount must be a non-negative number");
  if (!Number.isFinite(rawRate) || rawRate < 0 || rawRate > 100) throw new TypeError("Seller commission rate must be between 0 and 100");
  const commission = rawRate;
  const commissionAmount = Math.round(gross * commission) / 100;
  const sellerEarning = Math.round((gross - commissionAmount) * 100) / 100;
  return { commission, commissionAmount, sellerEarning };
};
