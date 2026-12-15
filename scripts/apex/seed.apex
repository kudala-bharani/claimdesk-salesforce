// Run as an administrator in an isolated demo org. The current user owns the data.
// Leave any existing records (including a reviewer's changes) untouched.
List<String> providers = new List<String>{
    'Juniper Demo Clinic', 'Atlas Sample Imaging', 'Fable Test Services', 'Pine Demo Center'
};
List<String> services = new List<String>{
    'Consultation', 'Imaging', 'Therapy visit', 'Laboratory panel'
};
Set<String> existing = new Set<String>();
for (Claim__c prior : [
    SELECT Reference__c FROM Claim__c WHERE Reference__c LIKE 'CD-DEMO-10%'
]) {
    existing.add(prior.Reference__c.toUpperCase());
}
List<Claim__c> claims = new List<Claim__c>();
Map<String, Integer> stages = new Map<String, Integer>();
for (Integer i = 1; i <= 12; i++) {
    String reference = 'CD-DEMO-' + String.valueOf(1000 + i);
    if (existing.contains(reference)) {
        continue;
    }
    Integer providerIndex = Math.mod(i - 1, providers.size());
    Integer stage = Math.mod(i - 1, 6);
    stages.put(reference, stage);
    claims.add(new Claim__c(
        Reference__c = reference,
        Member__c = 'Test member ' + String.valueOf(100 + i),
        Provider__c = providers[providerIndex],
        Service__c = services[providerIndex],
        Amount__c = 52.50 + 33.25 * i,
        Priority__c = Math.mod(i, 5) < 2 ? 'High' : 'Standard',
        Status__c = 'New'
    ));
}
if (!claims.isEmpty()) {
    insert claims;
}

// Use ordinary writes so both the due-date flow and the audit trigger run.
List<Claim__c> startReviews = new List<Claim__c>();
List<Claim__c> followUps = new List<Claim__c>();
for (Claim__c claim : claims) {
    Integer stage = stages.get(claim.Reference__c);
    if (stage < 2) {
        continue;
    }
    startReviews.add(new Claim__c(
        Id = claim.Id, Status__c = 'In Review',
        Review_Note__c = 'Started intake review and checked the submitted service details.'
    ));
    if (stage == 4) {
        followUps.add(new Claim__c(
            Id = claim.Id, Status__c = 'Needs Information',
            Review_Note__c = 'Requested the missing attachment from the submitting office.'
        ));
    } else if (stage == 5) {
        followUps.add(new Claim__c(
            Id = claim.Id, Status__c = 'Resolved',
            Review_Note__c = 'Confirmed all intake documents are present. Closed the review.'
        ));
    }
}
if (!startReviews.isEmpty()) {
    update startReviews;
}
if (!followUps.isEmpty()) {
    update followUps;
}
System.debug('ClaimDesk demo claims created: ' + claims.size());
