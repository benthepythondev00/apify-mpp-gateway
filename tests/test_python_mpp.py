import json
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "python"))

import apify_mpp_gateway as mpp  # noqa: E402


class TestPythonMppGateway(unittest.TestCase):
    def test_catalog_and_manifests_are_valid(self) -> None:
        catalog = mpp.load_catalog()
        self.assertEqual(catalog["publisher"], "benthepythondev")
        self.assertEqual(len(catalog["actors"]), 10)
        for actor in catalog["actors"]:
            self.assertTrue(actor["storeUrl"].startswith("https://apify.com/benthepythondev/"))
            self.assertTrue(actor["actorId"])

        for rel in ("package.json", "server.json", "glama.json", "schema.jsonld"):
            data = json.loads((REPO_ROOT / rel).read_text(encoding="utf-8"))
            self.assertIsInstance(data, dict)

        schema = json.loads((REPO_ROOT / "schema.jsonld").read_text(encoding="utf-8"))
        self.assertEqual(schema["@context"], "https://schema.org")
        types = {node["@type"] for node in schema["@graph"]}
        self.assertIn("SoftwareSourceCode", types)
        self.assertIn("WebAPI", types)

    def test_www_authenticate_roundtrip(self) -> None:
        catalog = mpp.load_catalog()
        actor = catalog["actors"][0]
        ch_tempo = mpp.build_challenge(actor, method="tempo", secret_key="py-test-key")
        ch_stripe = mpp.build_challenge(actor, method="stripe", secret_key="py-test-key")
        header = mpp.format_www_authenticate([ch_tempo, ch_stripe])
        parsed = mpp.parse_www_authenticate(header)
        self.assertEqual(len(parsed), 2)
        self.assertEqual([p["method"] for p in parsed], ["tempo", "stripe"])
        self.assertEqual(parsed[0]["requestDecoded"]["actor"], actor["fullName"])
        self.assertEqual(parsed[1]["requestDecoded"]["currency"], "usd")


if __name__ == "__main__":
    unittest.main()
