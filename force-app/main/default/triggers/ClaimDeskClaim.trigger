trigger ClaimDeskClaim on Claim__c (before insert, before update, before delete) {
    if (Trigger.isDelete) {
        ClaimDeskPolicy.preventCascade(Trigger.oldMap);
    } else {
        ClaimDeskPolicy.prepare(Trigger.new, Trigger.oldMap);
    }
}
