trigger ClaimDeskReview on Claim_Review__c (before insert, before update, before delete) {
    ClaimDeskPolicy.guardHistory(Trigger.isDelete ? Trigger.old : Trigger.new);
}
