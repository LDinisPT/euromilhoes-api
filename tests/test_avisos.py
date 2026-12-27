"""Testes dos avisos e das recolhas. Correr: python -m unittest discover tests"""
import json, os, sys, tempfile, unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
import milhao
import update


def corpo(rec):
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "m.json")
        update.escrever_push_msg(rec, p)
        with open(p, encoding="utf-8") as f:
            return json.load(f)["body"]


class Mensagem(unittest.TestCase):
    # 17/11/2026: 2 números e 1 estrela, 36,63 €
    NOV17 = {"date": "2026-11-17", "nums": [35, 37, 38, 46, 48], "stars": [1, 2]}

    def test_premio_sem_valor_publicado_nao_diz_sem_premio(self):
        c = corpo({**self.NOV17, "prizes": {}})
        self.assertNotIn("sem prémio", c.lower())
        self.assertIn("HÁ PRÉMIO", c)
        self.assertIn("valor por confirmar", c)
        self.assertIn("2 números e 1 estrela", c)

    def test_premio_com_so_parte_dos_valores_fica_por_confirmar(self):
        c = corpo({**self.NOV17, "prizes": {"2-1": {"prize": 5.0, "winners": 1}}})
        self.assertIn("valor por confirmar", c)

    def test_premio_com_valor_soma_as_apostas(self):
        # 3 apostas com a estrela 2 (2-1) e 3 sem ela (2-0)
        c = corpo({**self.NOV17, "prizes": {"2-1": {"prize": 5.0}, "2-0": {"prize": 3.5}}})
        self.assertIn("GANHOU 25,50 €", c)

    def test_sem_acertos_premiados(self):
        c = corpo({"date": "2026-12-25", "nums": [7, 16, 27, 39, 41], "stars": [1, 3], "prizes": {}})
        self.assertIn("sem prémio", c)
        self.assertNotIn("HÁ PRÉMIO", c)


class Milhao(unittest.TestCase):
    def test_desiste_depois_de_falhas_seguidas(self):
        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, "milhao.json")
            with open(out, "w", encoding="utf-8") as f:
                json.dump([{"date": "2026-11-27", "code": "RWR 15405", "location": "Lisboa"}], f)
            with mock.patch.object(milhao, "OUT", out), mock.patch.object(milhao, "DELAY", 0), \
                 mock.patch.object(milhao, "fetch", side_effect=TimeoutError("timed out")) as pedidos:
                milhao.main()
            self.assertLessEqual(pedidos.call_count, 4)
            with open(out, encoding="utf-8") as f:
                self.assertEqual(json.load(f)[0]["code"], "RWR 15405")


if __name__ == "__main__":
    unittest.main()
