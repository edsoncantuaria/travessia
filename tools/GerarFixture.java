import com.healthmarketscience.jackcess.*;
import java.io.File;
import java.math.BigDecimal;
import java.time.*;
import java.util.*;

/** Gera fixtures/mercearia-horizonte.accdb: dados 100% fictícios de uma mercearia de bairro, com sujeiras propositais para a auditoria. */
public class GerarFixture {
  static final String[] NOMES = {"Ana","Bruno","Carla","Diego","Elisa","Fabio","Gisele","Heitor","Iara","Jonas","Karina","Lucas","Marina","Nelson","Olivia","Paulo","Rita","Sergio","Tania","Ulisses","Vera","Wagner"};
  static final String[] SOBRE = {"Silva","Souza","Costa","Lima","Rocha","Alves","Pereira","Ribeiro","Moraes","Barros","Nunes","Teixeira"};
  static final String[] BAIRROS = {"Centro","Jardim das Flores","Vila Nova","Boa Vista","Santa Rita","Parque Sul"};
  static final String[][] PRODUTOS = {
    {"Arroz agulhinha 5kg","UN","18.90","24.90"},{"Feijao carioca 1kg","UN","5.20","7.90"},{"Acucar refinado 1kg","UN","3.10","4.99"},{"Cafe torrado 500g","UN","11.50","16.90"},
    {"Oleo de soja 900ml","UN","5.80","8.49"},{"Macarrao espaguete 500g","UN","2.60","4.29"},{"Leite integral 1L","UN","3.70","5.49"},{"Farinha de trigo 1kg","UN","3.90","5.99"},
    {"Sal refinado 1kg","UN","1.20","2.49"},{"Molho de tomate 340g","UN","1.90","3.49"},{"Biscoito recheado 140g","UN","1.80","3.29"},{"Refrigerante cola 2L","UN","6.40","9.99"},
    {"Suco de uva 1L","UN","6.10","9.49"},{"Agua mineral 1,5L","UN","1.30","2.79"},{"Sabao em po 1kg","UN","8.90","13.90"},{"Detergente 500ml","UN","1.70","2.99"},
    {"Papel higienico 12un","UN","14.00","21.90"},{"Banana prata kg","KG","3.20","5.90"},{"Tomate kg","KG","4.10","7.50"},{"Cebola kg","KG","3.60","6.20"},
    {"Batata kg","KG","3.80","6.40"},{"Pao frances kg","KG","9.50","16.00"},{"Queijo mussarela kg","KG","32.00","47.90"},{"Presunto fatiado kg","KG","24.00","36.90"},
    {"Ovos cartela 30","UN","15.00","22.90"},{"Manteiga 200g","UN","8.20","12.90"},{"Iogurte natural 170g","UN","1.40","2.79"},{"Margarina 500g","UN","5.10","8.20"},
    {"Cerveja lata 350ml","UN","2.90","4.99"},{"Carvao 3kg","UN","9.80","15.90"},{"Vassoura","UN","7.00","12.50"},{"Esponja de aco 8un","UN","2.20","3.99"}
  };
  public static void main(String[] a) throws Exception {
    File f = new File(a[0]); if (f.exists()) f.delete();
    Random r = new Random(20261204L);
    Database db = DatabaseBuilder.create(Database.FileFormat.V2010, f);
    Table forn = new TableBuilder("Fornecedores")
      .addColumn(new ColumnBuilder("IdFornecedor", DataType.LONG).setAutoNumber(true))
      .addColumn(new ColumnBuilder("Nome", DataType.TEXT)).addColumn(new ColumnBuilder("CNPJ", DataType.TEXT))
      .addColumn(new ColumnBuilder("Telefone", DataType.TEXT)).addColumn(new ColumnBuilder("Cidade", DataType.TEXT))
      .setPrimaryKey("IdFornecedor").toTable(db);
    Table prod = new TableBuilder("Produtos")
      .addColumn(new ColumnBuilder("IdProduto", DataType.LONG).setAutoNumber(true))
      .addColumn(new ColumnBuilder("Codigo", DataType.TEXT)).addColumn(new ColumnBuilder("Descricao", DataType.TEXT))
      .addColumn(new ColumnBuilder("IdFornecedor", DataType.LONG)).addColumn(new ColumnBuilder("PrecoCusto", DataType.MONEY))
      .addColumn(new ColumnBuilder("PrecoVenda", DataType.MONEY)).addColumn(new ColumnBuilder("Estoque", DataType.LONG))
      .addColumn(new ColumnBuilder("Unidade", DataType.TEXT)).addColumn(new ColumnBuilder("Ativo", DataType.BOOLEAN))
      .addColumn(new ColumnBuilder("DataCadastro", DataType.SHORT_DATE_TIME)).addColumn(new ColumnBuilder("Observacao", DataType.MEMO))
      .setPrimaryKey("IdProduto").toTable(db);
    Table cli = new TableBuilder("Clientes")
      .addColumn(new ColumnBuilder("IdCliente", DataType.LONG).setAutoNumber(true))
      .addColumn(new ColumnBuilder("Nome", DataType.TEXT)).addColumn(new ColumnBuilder("CPF", DataType.TEXT))
      .addColumn(new ColumnBuilder("Telefone", DataType.TEXT)).addColumn(new ColumnBuilder("Bairro", DataType.TEXT))
      .addColumn(new ColumnBuilder("LimiteFiado", DataType.MONEY)).setPrimaryKey("IdCliente").toTable(db);
    Table ven = new TableBuilder("Vendas")
      .addColumn(new ColumnBuilder("IdVenda", DataType.LONG).setAutoNumber(true))
      .addColumn(new ColumnBuilder("DataVenda", DataType.SHORT_DATE_TIME)).addColumn(new ColumnBuilder("IdCliente", DataType.LONG))
      .addColumn(new ColumnBuilder("FormaPagamento", DataType.TEXT)).addColumn(new ColumnBuilder("Total", DataType.MONEY))
      .setPrimaryKey("IdVenda").toTable(db);
    Table it = new TableBuilder("ItensVenda")
      .addColumn(new ColumnBuilder("IdItem", DataType.LONG).setAutoNumber(true))
      .addColumn(new ColumnBuilder("IdVenda", DataType.LONG)).addColumn(new ColumnBuilder("IdProduto", DataType.LONG))
      .addColumn(new ColumnBuilder("Quantidade", DataType.DOUBLE)).addColumn(new ColumnBuilder("PrecoUnit", DataType.MONEY))
      .setPrimaryKey("IdItem").toTable(db);

    String[] fn = {"Distribuidora Aurora","Atacado Sao Jorge","Hortifruti do Vale","Laticinios Serra Azul","Bebidas Litoral","Limpeza Total","Padaria Industrial Trigo","Mercantil Norte"};
    String[] cnpjs = {"11222333000181","44555666000102","77888999000173","12345678000195","98765432000110","55667788000190","33221100000166","10293847000130"};
    for (int i = 0; i < fn.length; i++) forn.addRow(Column.AUTO_NUMBER, fn[i], i == 6 ? "00.000.000/0000-00" : cnpjs[i], "(21) 9" + (3000 + r.nextInt(6999)) + "-" + (1000 + r.nextInt(8999)), "Cidade " + (i % 3 + 1));
    LocalDate base = LocalDate.of(2026, 1, 5);
    for (int i = 0; i < PRODUTOS.length; i++) {
      String[] p = PRODUTOS[i];
      int estoque = (i == 3) ? -4 : 5 + r.nextInt(90);                       // estoque negativo proposital
      Integer idForn = (i == 11) ? Integer.valueOf(99) : Integer.valueOf(1 + (i % fn.length)); // fornecedor inexistente proposital
      LocalDateTime cad = (i == 7) ? null : base.plusDays(i * 3L).atTime(9, 30).atZone(ZoneId.systemDefault()).toLocalDateTime();
      prod.addRow(Column.AUTO_NUMBER, String.format("P%04d", i + 1), (i == 9) ? "  " : p[0], idForn, new BigDecimal(p[2]), new BigDecimal(p[3]), estoque, p[1], i != 14, cad, (i % 5 == 0) ? "Produto de giro rapido. Conferir validade." : null);
    }
    int ncli = 60; String[] cpfs = new String[ncli];
    for (int i = 0; i < ncli; i++) {
      String nome = NOMES[r.nextInt(NOMES.length)] + " " + SOBRE[r.nextInt(SOBRE.length)];
      String cpf = cpfValido(r);
      if (i == 11) cpf = cpfs[3];                // CPF duplicado proposital
      if (i == 20) cpf = "123.456.789-00";       // CPF inválido proposital
      cpfs[i] = cpf;
      cli.addRow(Column.AUTO_NUMBER, (i == 30) ? "" : nome, cpf, "(21) 9" + (1000 + r.nextInt(8999)) + "-" + (1000 + r.nextInt(8999)), BAIRROS[r.nextInt(BAIRROS.length)], new BigDecimal(100 * r.nextInt(10)));
    }
    String[] formas = {"Dinheiro","Pix","Cartao debito","Cartao credito","Fiado"};
    int nv = 300, ni = 0;
    for (int v = 1; v <= nv; v++) {
      LocalDateTime dt = LocalDate.of(2026, 1, 6).plusDays(r.nextInt(330)).atTime(8 + r.nextInt(11), r.nextInt(60));
      Integer idc = r.nextInt(100) < 55 ? Integer.valueOf(1 + r.nextInt(ncli)) : null;
      String fp = formas[r.nextInt(formas.length)]; if ("Fiado".equals(fp) && idc == null) fp = "Dinheiro";
      int n = 1 + r.nextInt(5); BigDecimal total = BigDecimal.ZERO; List<Object[]> itens = new ArrayList<>();
      for (int k = 0; k < n; k++) {
        int ip = r.nextInt(PRODUTOS.length); String[] p = PRODUTOS[ip];
        double q = "KG".equals(p[1]) ? Math.round((0.2 + r.nextDouble() * 2.3) * 1000) / 1000.0 : 1 + r.nextInt(4);
        BigDecimal pu = new BigDecimal(p[3]); total = total.add(pu.multiply(BigDecimal.valueOf(q)));
        int idProd = (v == 77 && k == 0) ? 500 : ip + 1;                      // item órfão proposital
        itens.add(new Object[]{idProd, q, pu});
      }
      BigDecimal tt = total.setScale(2, java.math.RoundingMode.HALF_UP); if (v == 150) tt = tt.add(new BigDecimal("1.00")); // total divergente proposital
      ven.addRow(Column.AUTO_NUMBER, dt, idc, fp, tt);
      for (Object[] x : itens) { it.addRow(Column.AUTO_NUMBER, v, x[0], x[1], x[2]); ni++; }
    }
    db.close();
    System.out.println("ok " + f + " fornecedores=" + fn.length + " produtos=" + PRODUTOS.length + " clientes=" + ncli + " vendas=" + nv + " itens=" + ni);
  }
  static String cpfValido(Random r) {
    int[] d = new int[11]; do { for (int i = 0; i < 9; i++) d[i] = r.nextInt(10); } while (java.util.Arrays.stream(d, 0, 9).distinct().count() == 1);
    for (int t = 9; t < 11; t++) { int s = 0; for (int i = 0; i < t; i++) s += d[i] * (t + 1 - i); d[t] = ((s * 10) % 11) % 10; }
    return String.format("%d%d%d.%d%d%d.%d%d%d-%d%d", d[0],d[1],d[2],d[3],d[4],d[5],d[6],d[7],d[8],d[9],d[10]);
  }
}
