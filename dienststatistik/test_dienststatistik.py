import copy, unittest
from dienststatistik import *
D="2027-01-03"; TITLE="1234567"; KEY="test_variant"
DESCRIPTION="synthetic exact plan"
TIMESTAMP="2026-12-31T12:00:00Z"
def fixture():
    e={"summary":TITLE,"id":"synthetic","start":D+"T08:00:00+01:00","end":D+"T09:00:00+01:00","description":DESCRIPTION,"status":"confirmed"}
    d={"duty_id":TITLE,"start":"08:00","end":"09:00","end_day_offset":0,"valid_dates":[D],"operational_status":"SOURCE_GEOMETRY_LABEL_CONTINUITY_PASS","description":DESCRIPTION,"official":{"km":"12.345","paid":"0.55","driving":"0.40","pause":"0.05","shift":"1.00"},"activities":[{"kind":"stationary","start":"08:00","end":"08:10","minutes":10},{"kind":"trip","start":"08:10","end":"08:50","raw_code":"L123*","origin":"A","destination":"B"},{"kind":"non_revenue","start":"08:50","end":"09:00"}]}
    m={"metadata":{"status":"PRODUCTION_AUTHORIZED"},"calendar_index":{D:{TITLE:KEY}},"duties":{KEY:d}}
    g={"variants":{KEY:{"direct_selection":"unique","direct_pdf":{"trips":[{"trip_id":"1111123","line":"1111","origin":"A","destination":"B","stops":[{"time":"08:10"},{"time":"08:50"}]}]}}}}
    return e,m,g
class Tests(unittest.TestCase):
    def setUp(self):self.e,self.m,self.g=fixture()
    def build(self,events=None):return build([self.e] if events is None else events,self.m,"hash",self.g,"geohash")
    def test_exact(self):
        r=self.build()[D];self.assertEqual(r["quality"],"matched_plan");self.assertEqual(r["planned"]["total_meters"],12345);self.assertEqual(r["planned"]["paid_minutes"],55);self.assertEqual(r["planned"]["trip_count"],1);self.assertEqual(r["planned"]["stationary_minutes"],10);self.assertEqual(r["lines"],["1111"])
    def test_minutes(self):self.assertEqual(hm("7.48"),468)
    def test_invalid_minutes(self):
        with self.assertRaises(ValueError):hm("7.60")
    def test_null(self):
        r=self.build()[D];self.assertIsNone(r["planned"]["deadhead_meters"]);self.assertIsNone(r["planned"]["work_minutes"]);self.assertTrue(all(v is None for v in r["actual"].values()))
    def test_exact_marker(self):
        self.e["description"]+="\nDienstplan-Calendar DAILY_OVERRIDE";self.assertEqual(self.build()[D]["quality"],"matched_plan")
    def test_wrong_description(self):
        self.e["description"]="changed";r=self.build()[D];self.assertEqual(r["planned"]["span_minutes"],60);self.assertIsNone(r["planned"]["total_meters"])
    def test_wrong_variant(self):
        self.m["calendar_index"]={};self.assertIn("NO_ACCEPTED_EXACT_VARIANT",self.build()[D]["issues"])
    def test_ambiguous_line(self):
        t=copy.deepcopy(self.g["variants"][KEY]["direct_pdf"]["trips"][0]);t["trip_id"]="2222123";self.g["variants"][KEY]["direct_pdf"]["trips"].append(t);self.assertFalse(self.build()[D]["lines_complete"])
    def test_duplicate_events(self):
        a=copy.deepcopy(self.e);a["id"]="two";self.assertEqual(self.build([self.e,a])[D]["kind"],"conflict")
    def test_idempotent(self):
        a=merge({},self.build(),TIMESTAMP);b=merge(a,self.build(),"2027-01-01T00:00:00Z");self.assertEqual(a,b)
    def test_revision(self):
        a=merge({},self.build(),TIMESTAMP);self.e["description"]="changed";b=merge(a,self.build(),TIMESTAMP);self.assertEqual(len(b["days"][D]),2);self.assertEqual(b["days"][D][0],a["days"][D][0]);self.assertEqual(b["parent_digest"],digest(a));self.assertEqual(b["days"][D][1]["previous_reliable_revision"],1)
    def test_cleanup_absence(self):
        a=merge({},self.build(),TIMESTAMP);self.assertEqual(merge(a,self.build([]),TIMESTAMP),a)
    def test_source_error(self):
        self.m["metadata"]["status"]="invalid"
        with self.assertRaises(ValueError):self.build()
    def test_bad_timeline(self):
        self.m["duties"][KEY]["activities"][1]["start"]="08:12";self.assertIn("SOURCE_VALIDATION_FAILED",self.build()[D]["issues"])
    def test_non_duty(self):
        self.e.update(summary="Ruhe",start_date=D,end_date="2027-01-04");self.assertEqual(self.build()[D]["kind"],"free")
    def test_sick(self):
        self.e.update(summary="Krank",start_date=D,end_date="2027-01-04");self.assertEqual(self.build()[D]["kind"],"sick")
    def test_unknown(self):
        self.e["summary"]="Other training";self.assertEqual(self.build()[D]["kind"],"unknown")
    def test_missing_coverage(self):
        a=merge({},self.build(),TIMESTAMP);r=report(a,D,"2027-01-04");self.assertEqual(r["day_counts"]["missing"],1);self.assertIsNone(r["metrics"]["total_meters"]["complete_total"]);self.assertEqual(r["metrics"]["total_meters"]["known_sum"],12345)
    def test_corruption(self):
        a=merge({},self.build(),TIMESTAMP);a["days"][D][0]["record"]["planned"]["total_meters"]=1
        with self.assertRaises(ValueError):report(a,D,D)
    def test_archive_head(self):
        a=merge({},self.build(),TIMESTAMP);self.e["description"]="changed";b=merge(a,self.build(),TIMESTAMP);self.assertEqual(select_head([b,a]),b)
    def test_archive_missing_parent(self):
        a=merge({},self.build(),TIMESTAMP);self.e["description"]="changed";b=merge(a,self.build(),TIMESTAMP)
        with self.assertRaises(ValueError):select_head([b])
    def test_archive_fork(self):
        a=merge({},self.build(),TIMESTAMP);self.e["description"]="changed";b=merge(a,self.build(),TIMESTAMP);self.e["description"]="different";c=merge(a,self.build(),TIMESTAMP)
        with self.assertRaises(ValueError):select_head([a,b,c])
    def test_midnight(self):
        d=self.m["duties"][KEY];d.update(start="23:30",end="00:30",end_day_offset=1,activities=[{"kind":"trip","start":"23:30","end":"00:30","raw_code":"L123*","origin":"A","destination":"B"}]);self.e.update(start=D+"T23:30:00+01:00",end="2027-01-04T00:30:00+01:00");self.assertEqual(self.build()[D]["planned"]["movement_minutes"],60)
    def test_provisional(self):
        d=self.m["duties"][KEY];d["source_correction"]={"owner_authorized":True};d["official"]["paid"]=None;self.assertEqual(self.build()[D]["quality"],"provisional_corrected_plan");self.assertIsNone(self.build()[D]["planned"]["paid_minutes"])
    def test_canceled(self):
        self.e["status"]="cancelled";self.assertEqual(self.build(),{})
    def test_multiday_leave(self):
        self.e.update(summary="Urlaub",start_date=D,end_date="2027-01-06");self.assertEqual(len(self.build()),3)
if __name__=="__main__":unittest.main()
