import { useState, useEffect } from "react";
import { Card, CardContent } from "../ui/card";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Plus, Edit, Trash2, Users, Tag, QrCode, Printer, Download, RefreshCw } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import QRCode from "qrcode";
import * as api from "../../services/api";

interface Table {
  id: string;
  name: string;
  serialNumber?: number;
  seats: number;
  category: string;
  status: "available" | "occupied" | "merged";
  qrToken?: string | null;
  qrEnabled?: boolean;
}

export function TablesPage() {
  const [tables, setTables] = useState<Table[]>([]);
  const [tableCategories, setTableCategories] = useState<api.TableCategory[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [catDialogOpen, setCatDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [qrDialogOpen, setQrDialogOpen] = useState(false);
  const [editingTable, setEditingTable] = useState<Table | null>(null);
  const [tableToDelete, setTableToDelete] = useState<Table | null>(null);
  const [qrTable, setQrTable] = useState<Table | null>(null);
  const [qrDialogImageUrl, setQrDialogImageUrl] = useState("");
  const [regeneratingQR, setRegeneratingQR] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  
  const [formData, setFormData] = useState({
    name: "",
    seats: "",
    category: "",
  });

  // Load tables and categories from API
  useEffect(() => {
    const loadData = async () => {
      try {
        const [tablesData, categoriesData] = await Promise.all([
          api.getTables(),
          api.getTableCategories()
        ]);
        setTables(tablesData);
        setTableCategories(categoriesData);
        if (categoriesData.length > 0) {
          setFormData(prev => ({ ...prev, category: categoriesData[0].name }));
        }
      } catch (error) {
        console.error("Error loading data:", error);
      }
    };
    
    loadData();
  }, []);

  const handleAdd = () => {
    setEditingTable(null);
    setFormData({ 
      name: "", 
      seats: "", 
      category: tableCategories.length > 0 ? tableCategories[0].name : "General" 
    });
    setDialogOpen(true);
  };

  const getQrPayload = (table: Table | null) => {
    if (!table?.qrToken) return "";
    const configuredBase = import.meta.env.VITE_PUBLIC_ORDERING_URL?.trim().replace(/\/+$/, "");
    const runtimeWebBase =
      window.location.protocol === "http:" || window.location.protocol === "https:"
        ? window.location.origin.replace(/\/+$/, "")
        : "";
    const baseUrl = configuredBase || runtimeWebBase;
    if (!baseUrl) return "";

    try {
      const url = new URL(baseUrl);
      url.searchParams.set("qr", table.qrToken);
      return url.toString();
    } catch {
      return "";
    }
  };

  const createQrDataUrl = async (qrPayload: string, width: number) => {
    return QRCode.toDataURL(qrPayload, {
      width,
      margin: 1,
      errorCorrectionLevel: "M",
    });
  };

  const openQRDialog = (table: Table) => {
    setQrTable(table);
    setQrDialogOpen(true);
  };

  useEffect(() => {
    const buildDialogQr = async () => {
      if (!qrDialogOpen || !qrTable) {
        setQrDialogImageUrl("");
        return;
      }

      const qrPayload = getQrPayload(qrTable);
      if (!qrPayload) {
        setQrDialogImageUrl("");
        return;
      }

      try {
        const imageUrl = await createQrDataUrl(qrPayload, 360);
        setQrDialogImageUrl(imageUrl);
      } catch (error) {
        console.error("Failed to generate table QR image:", error);
        setQrDialogImageUrl("");
      }
    };

    void buildDialogQr();
  }, [qrDialogOpen, qrTable]);

  const handleRegenerateQR = async () => {
    if (!qrTable) return;
    try {
      setRegeneratingQR(true);
      const updatedTable = await api.regenerateTableQR(qrTable.id);
      setTables(prev => prev.map(t => (t.id === qrTable.id ? updatedTable : t)));
      setQrTable(updatedTable);
    } catch (error) {
      console.error("Failed to regenerate table QR:", error);
      alert("Failed to regenerate QR. Please try again.");
    } finally {
      setRegeneratingQR(false);
    }
  };

  const createQrLabelBlob = async (table: Table): Promise<Blob> => {
    const qrPayload = getQrPayload(table);
    if (!qrPayload) {
      throw new Error("QR payload is not available");
    }

    const qrLabelDataUrl = await createQrDataUrl(qrPayload, 480);
    const qrImage = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = qrLabelDataUrl;
    });

    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 840;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas not supported");
    }

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = "#0C3B2E";
    ctx.font = "bold 36px Arial";
    ctx.textAlign = "center";
    const tableLabel = table.serialNumber ? String(table.serialNumber).padStart(2, "0") : table.name;
    ctx.fillText(`TABLE ${tableLabel}`, canvas.width / 2, 70);

    ctx.fillStyle = "#4B5563";
    ctx.font = "24px Arial";
    ctx.fillText(`${table.category} • ${table.seats} seats`, canvas.width / 2, 110);

    const qrSize = 480;
    const qrX = (canvas.width - qrSize) / 2;
    const qrY = 150;
    ctx.drawImage(qrImage, qrX, qrY, qrSize, qrSize);

    ctx.fillStyle = "#111827";
    ctx.font = "18px Arial";
    ctx.fillText("Scan to order", canvas.width / 2, 680);

    const wrappedLines: string[] = [];
    const maxWidth = 560;
    const words = qrPayload.split(" ");
    let current = "";
    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth) {
        if (current) wrappedLines.push(current);
        current = word;
      } else {
        current = test;
      }
    }
    if (current) wrappedLines.push(current);

    if (wrappedLines.length === 0) {
      wrappedLines.push(qrPayload);
    }

    ctx.fillStyle = "#6B7280";
    ctx.font = "14px Arial";
    wrappedLines.forEach((line, index) => {
      ctx.fillText(line, canvas.width / 2, 720 + index * 18);
    });

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Failed to generate QR label image"));
      }, "image/png");
    });

    return outBlob;
  };

  const handleDownloadQR = async (tableArg?: Table) => {
    const targetTable = tableArg || qrTable;
    const qrPayload = getQrPayload(targetTable || null);
    if (!qrPayload || !targetTable) return;
    try {
      const blob = await createQrLabelBlob(targetTable);
      const objectUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `table-${targetTable.serialNumber || targetTable.name}-qr-label.png`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.URL.revokeObjectURL(objectUrl);
    } catch (error) {
      console.error("Failed to download QR:", error);
      alert("Failed to download QR image.");
    }
  };

  const handlePrintQR = async (tableArg?: Table) => {
    const targetTable = tableArg || qrTable;
    const qrPayload = getQrPayload(targetTable || null);
    if (!qrPayload || !targetTable) return;
    try {
      const labelBlob = await createQrLabelBlob(targetTable);
      const labelUrl = URL.createObjectURL(labelBlob);
      const popup = window.open("", "_blank", "width=700,height=900");
      if (!popup) return;
      popup.document.write(`
        <html>
          <head><title>Table QR Label</title></head>
          <body style="margin:0; text-align:center; background:#fff;">
            <img src="${labelUrl}" alt="QR Label" style="max-width:100%; height:auto;" />
          </body>
        </html>
      `);
      popup.document.close();
      setTimeout(() => {
        popup.print();
        URL.revokeObjectURL(labelUrl);
      }, 250);
    } catch (error) {
      console.error("Failed to print QR:", error);
      alert("Failed to print QR label.");
    }
  };

  const handleEdit = (table: Table) => {
    setEditingTable(table);
    setFormData({
      name: table.name,
      seats: table.seats.toString(),
      category: table.category,
    });
    setDialogOpen(true);
  };

  const handleDelete = (table: Table) => {
    setTableToDelete(table);
    setDeleteDialogOpen(true);
  };

  const confirmDelete = async () => {
    if (tableToDelete) {
      try {
        await api.deleteTable(tableToDelete.id);
        setTables(prev => prev.filter(t => t.id !== tableToDelete.id));
        setDeleteDialogOpen(false);
        setTableToDelete(null);
      } catch (error) {
        console.error("Error deleting table:", error);
      }
    }
  };

  const handleAddCategory = async () => {
    if (!newCatName.trim()) return;
    try {
      const newCat = await api.createTableCategory({ name: newCatName });
      setTableCategories(prev => [...prev, newCat]);
      setNewCatName("");
    } catch (error) {
      console.error("Error creating category:", error);
    }
  };

  const handleDeleteCategory = async (id: string) => {
    try {
      await api.deleteTableCategory(id);
      setTableCategories(prev => prev.filter(c => c.id !== id));
    } catch (error) {
      console.error("Error deleting category:", error);
    }
  };

  const handleSave = async () => {
    if (!formData.name) {
      alert("Please enter a table name");
      return;
    }

    if (!formData.seats || formData.seats === "") {
      alert("Please enter the number of seats");
      return;
    }

    const seats = parseInt(formData.seats);
    
    if (isNaN(seats) || seats <= 0) {
      alert("Please enter a valid positive number for seats");
      return;
    }

    try {
      if (editingTable) {
        // Edit existing table
        const updatedTable = await api.updateTable(editingTable.id, {
          name: formData.name,
          seats,
          category: formData.category,
        });
        
        setTables(prev =>
          prev.map(t =>
            t.id === editingTable.id ? updatedTable : t
          )
        );
      } else {
        // Add new table
        const newTable = await api.createTable({
          name: formData.name,
          seats,
          category: formData.category,
          status: "available",
        });
        
        setTables(prev => [...prev, newTable]);
      }

      setDialogOpen(false);
      setFormData({ name: "", seats: "", category: "General" });
    } catch (error) {
      console.error("Error saving table:", error);
    }
  };

  const groupedTables = tables.reduce((acc, table) => {
    if (!acc[table.category]) {
      acc[table.category] = [];
    }
    acc[table.category].push(table);
    return acc;
  }, {} as Record<string, Table[]>);

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-6">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h2 className="text-gray-900 mb-2">Table Management</h2>
          <p className="text-muted-foreground">Add, edit, and organize restaurant tables</p>
        </div>
        <div className="flex gap-2">
          <Button
            onClick={() => setCatDialogOpen(true)}
            variant="outline"
            className="transition-all"
          >
            <Tag className="size-4 mr-2" />
            Manage Categories
          </Button>
          <Button
            onClick={handleAdd}
            className="text-white transition-all"
            style={{ backgroundColor: '#6D9773' }}
            onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
            onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
          >
            <Plus className="size-4 mr-2" />
            Add Table
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <Card className="border" style={{ backgroundColor: '#6D977310', borderColor: '#6D9773' }}>
          <CardContent className="p-6">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-muted-foreground mb-1">Total Tables</p>
                <p style={{ color: '#0C3B2E' }}>{tables.length}</p>
              </div>
              <div className="size-12 rounded-full flex items-center justify-center" style={{ backgroundColor: '#6D9773' }}>
                <Users className="size-6 text-white" />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border" style={{ backgroundColor: '#6D977310', borderColor: '#6D9773' }}>
          <CardContent className="p-6">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-muted-foreground mb-1">Total Seats</p>
                <p style={{ color: '#0C3B2E' }}>{tables.reduce((sum, t) => sum + t.seats, 0)}</p>
              </div>
              <div className="size-12 rounded-full flex items-center justify-center" style={{ backgroundColor: '#6D9773' }}>
                <Users className="size-6 text-white" />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border" style={{ backgroundColor: '#6D977310', borderColor: '#6D9773' }}>
          <CardContent className="p-6">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-muted-foreground mb-1">Categories</p>
                <p style={{ color: '#0C3B2E' }}>{Object.keys(groupedTables).length}</p>
              </div>
              <div className="size-12 rounded-full flex items-center justify-center" style={{ backgroundColor: '#6D9773' }}>
                <Users className="size-6 text-white" />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Tables by Category */}
      <div className="space-y-6">
        {Object.entries(groupedTables).map(([category, categoryTables]) => (
          <div key={category}>
            <h3 className="text-gray-900 mb-4">{category}</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {(categoryTables as Table[])
                .sort((a, b) => {
                  // Sort by serial number first, then by name as fallback
                  if (a.serialNumber !== undefined && b.serialNumber !== undefined) {
                    return a.serialNumber - b.serialNumber;
                  }
                  if (a.serialNumber !== undefined) return -1;
                  if (b.serialNumber !== undefined) return 1;
                  return a.name.localeCompare(b.name);
                })
                .map(table => (
                  <Card key={table.id} className="hover:shadow-lg transition-shadow">
                    <CardContent className="p-6">
                      <div className="flex justify-between items-start mb-4">
                        <div>
                          <p className="text-gray-900 mb-1">
                            Table {table.serialNumber ? String(table.serialNumber).padStart(2, '0') : table.name}
                          </p>
                          <div className="flex items-center gap-1 text-muted-foreground">
                            <Users className="size-4" />
                            <span>{table.seats} seats</span>
                          </div>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openQRDialog(table)}
                          className="flex-1"
                        >
                          <QrCode className="size-3 mr-1" />
                          QR
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleEdit(table)}
                          className="flex-1"
                        >
                          <Edit className="size-3 mr-1" />
                          Edit
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleDelete(table)}
                          className="flex-1 text-red-600 hover:text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="size-3 mr-1" />
                          Delete
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
            </div>
          </div>
        ))}
      </div>
      </div>

      {/* Add/Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="p-6">
          <DialogHeader>
            <DialogTitle>{editingTable ? "Edit Table" : "Add New Table"}</DialogTitle>
            <DialogDescription>
              {editingTable ? "Update table information" : "Enter the details for the new table"}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="name">Table Name</Label>
              <Input
                id="name"
                type="text"
                placeholder="e.g., A1, B2, VIP1"
                value={formData.name}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormData({ ...formData, name: e.target.value })}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="seats">Number of Seats</Label>
              <Input
                id="seats"
                type="number"
                min="1"
                placeholder="Enter number of seats"
                value={formData.seats}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFormData({ ...formData, seats: e.target.value })}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="category">Table Category</Label>
              <Select value={formData.category} onValueChange={(value: string) => setFormData({ ...formData, category: value })}>
                <SelectTrigger id="category">
                  <SelectValue placeholder="Select Category" />
                </SelectTrigger>
                <SelectContent>
                  {tableCategories.map(cat => (
                    <SelectItem key={cat.id} value={cat.name}>{cat.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              className="text-white transition-all"
              style={{ backgroundColor: '#6D9773' }}
              onMouseEnter={(e: any) => e.currentTarget.style.backgroundColor = '#5A7F61'}
              onMouseLeave={(e: any) => e.currentTarget.style.backgroundColor = '#6D9773'}
            >
              {editingTable ? "Save Changes" : "Add Table"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Manage Categories Dialog */}
      <Dialog open={catDialogOpen} onOpenChange={setCatDialogOpen}>
        <DialogContent className="p-6">
          <DialogHeader>
            <DialogTitle>Manage Table Categories</DialogTitle>
            <DialogDescription>
              Add or remove categories for your tables
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="flex gap-2">
              <Input
                placeholder="New category name"
                value={newCatName}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewCatName(e.target.value)}
              />
              <Button onClick={handleAddCategory} style={{ backgroundColor: '#6D9773' }} className="text-white">
                Add
              </Button>
            </div>

            <div className="space-y-2 max-h-[300px] overflow-y-auto">
              {tableCategories.map((cat) => (
                <div key={cat.id} className="flex justify-between items-center p-2 border rounded">
                  <span>{cat.name}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleDeleteCategory(cat.id)}
                    className="text-red-600 hover:text-red-700 hover:bg-red-50"
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button onClick={() => setCatDialogOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Table</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete Table {tableToDelete?.serialNumber ? String(tableToDelete.serialNumber).padStart(2, '0') : tableToDelete?.name}? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              className="bg-red-600 hover:bg-red-700"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={qrDialogOpen} onOpenChange={setQrDialogOpen}>
        <DialogContent className="max-w-md p-6">
          <DialogHeader>
            <DialogTitle>Table QR Code</DialogTitle>
            <DialogDescription>
              {qrTable
                ? `Table ${qrTable.serialNumber ? String(qrTable.serialNumber).padStart(2, '0') : qrTable.name}`
                : "Manage QR code"}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {qrTable && getQrPayload(qrTable) ? (
              <>
                <div className="rounded border p-3 flex justify-center">
                  {qrDialogImageUrl ? (
                    <img
                      src={qrDialogImageUrl}
                      alt="Table QR"
                      className="w-64 h-64"
                    />
                  ) : (
                    <div className="w-64 h-64 flex items-center justify-center text-sm text-muted-foreground">
                      Generating QR...
                    </div>
                  )}
                </div>
                <Input value={getQrPayload(qrTable)} readOnly />
              </>
            ) : qrTable?.qrToken ? (
              <div className="p-3 rounded border border-yellow-300 bg-yellow-50 text-sm text-yellow-900">
                QR link base URL is not configured for this app build. Set <code>VITE_PUBLIC_ORDERING_URL</code> to your frontend URL and rebuild.
              </div>
            ) : (
              <div className="p-3 rounded border border-yellow-300 bg-yellow-50 text-sm text-yellow-900">
                QR token not found for this table. Regenerate QR to continue.
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => handlePrintQR()} disabled={!qrTable || !getQrPayload(qrTable)}>
              <Printer className="size-4 mr-2" />
              Print
            </Button>
            <Button variant="outline" onClick={() => handleDownloadQR()} disabled={!qrTable || !getQrPayload(qrTable)}>
              <Download className="size-4 mr-2" />
              Download
            </Button>
            <Button onClick={handleRegenerateQR} disabled={regeneratingQR || !qrTable}>
              <RefreshCw className={`size-4 mr-2 ${regeneratingQR ? "animate-spin" : ""}`} />
              Regenerate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}


